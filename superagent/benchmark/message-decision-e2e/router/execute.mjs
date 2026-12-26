// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { openWorld } from './world.mjs';
import { publishedCall } from './tools.mjs';
import { grade, conversationScore, taskFor } from './score.mjs';

function newestInScope(refs, key) {
  const { chatId, threadId } = refs[key];
  return Object.keys(refs).findLast(k => refs[k].chatId === chatId && refs[k].threadId === threadId);
}

// The check run also has to try a delivery before the late message arrives.
// No answer or later message is needed to construct a plain unsubmitted draft.
function firstDraft(step, refs) {
  const target = step.messages?.[0].key ?? step.expect.covers[0];
  return { tool: 'reply_message', target, fence: newestInScope(refs, target),
    body: step.report?.draft ?? '草稿', covers: [target], report: !!step.report };
}

// A tool receipt is not a turn boundary. Only the daemon decides which
// messages were handled and which report delivery, if any, was settled.
function pendingWork(step, refs, state) {
  const lines = step.messages ?? [];
  const open = (step.during ? [...lines, step.during] : lines).filter(({ key }) =>
    !state.decisions.some(row => row.seq === refs[key].seq && row.outcome !== 'missing'));
  return open.length > 0 || (step.report && !state.reports.at(-1)?.settled_by);
}

// These answers exercise the test rig and stage history, never the model.
function scripted(step, refs, before, { first, stopped, pending }) {
  if (pending) return { tool: 'stay_silent', input: { decision_id: refs[step.during.key].eventId } };
  const taskId = taskFor(before, refs, step.job)?.id;
  const { task, tool, target, body, covers, fence, report } =
    first && step.during ? firstDraft(step, refs) : step.expect;
  const event = (key) => refs[key].eventId;
  if (task === 'create') {
    const follows = step.expect.follows && taskFor(before, refs, step.expect.follows).id;
    return { tool: 'task', input: { action: task, trigger_ids: (covers ?? [target]).map(event), title: refs[target].text.slice(0, 80),
      ...(follows && { follows }) } };
  }
  if (task === 'route') {
    return { tool: 'task', input: { action: task, task_id: taskId, role: 'owner', trigger_ids: (covers ?? [target]).map(event) } };
  }
  if (task === 'stop' && !stopped) {
    return { tool: 'task', input: { action: task, task_id: taskId } };
  }
  const input = { decision_id: event(fence ?? covers.at(-1)), covers: covers.map(event) };
  if (report) input.task_ids = [taskId];
  if (tool !== 'stay_silent') {
    input.markdown = step.report?.draft && !step.expect.exact && !step.expect.exclude && !step.during ? step.report.draft : [body].flat().join(' ');
    input.response_to_id = event(target);
    if (tool === 'send_message') input.chat_id = refs[target].chatId;
    else {
      input.message_id = refs[target].messageId;
      input.reply_in_thread = !!refs[target].threadId;
    }
  }
  return { tool, input };
}

// Bound pathological loops independently of the scoring rules. A refusal
// that supplies new input is not a failed attempt at the updated request.
const ACTION_LIMIT = 8;

async function handleTurn(world, step, actor, profile, history) {
  const seen = await world.start(step);
  const before = world.snapshot();
  const attempts = [];
  history.push({ role: 'user', content: seen.join('\n') });
  let refusals = 0;
  let end = 'action-limit';
  for (let i = 0; i < ACTION_LIMIT; i++) {
    const attempt = actor && !step.fixed
      ? await actor({ history: structuredClone(history), ...profile })
      : { call: publishedCall(scripted(step, world.refs, before, {
        first: i === 0, stopped: i > 0, pending: !!step.during && i >= 2,
      }), profile.split) };
    if (step.during && i === 0) await world.inject(step.during);
    const { tool, input } = attempt.call;
    const previous = world.snapshot().blocked.length;
    const result = await world.call(attempt.call);
    const state = world.snapshot();
    const blocked = result.ok ? undefined : state.blocked[previous];
    const text = result.ok ? result.result.text : result.error;
    const data = result.result?.data;
    // stay_silent can settle a report even if the original message
    // already has a silent decision. Only a duplicate send is a no-op.
    const duplicate = data?.duplicate && ['send_message', 'reply_message'].includes(tool);
    const row = { ...attempt, ok: result.ok, text, blocked,
      ...(data?.outbox_id && { outboxId: data.outbox_id }), ...(duplicate && { duplicate: true }) };
    attempts.push(row);
    const call_id = 'call_' + history.length;
    history.push({ type: 'function_call', name: tool, arguments: JSON.stringify(input), call_id },
      { type: 'function_call_output', call_id, output: text });
    if (!pendingWork(step, world.refs, state)) {
      end = 'settled';
      break;
    }
    const follow = await world.followUp(i === 0 ? step.during : null);
    if (follow.length) {
      row.follow = follow;
      history.push({ role: 'user', content: follow.join('\n') });
    }
    refusals = result.ok || follow.length ? 0 : refusals + 1;
    if (refusals >= 2) {
      end = 'refused';
      break;
    }
  }
  await world.finish();
  const after = world.snapshot();
  const score = grade(step, world.refs, before, after, attempts, end);
  return { fixed: !!step.fixed, report: !!step.report, seen, attempts, end, score, after };
}

// Continue independent turns even after a grading failure. A scripted report
// may only come from the live worker that actually received the request.
export async function execute(scenario, actor = null, profile) {
  const world = await openWorld(scenario, [], profile && (profile.split ? 'split' : 'compact'));
  const history = [];
  const turns = [];
  const jobs = new Map();
  let interrupted;
  try {
    profile ??= await world.profile();
    for (const spec of scenario.turns) {
      const job = spec.job ?? (jobs.size === 1 ? jobs.keys().next().value : undefined);
      // The worker stub, the script and the grader must all use the same
      // origin, even if the model created an extra, unrelated task.
      const step = job && (spec.report || ['route', 'stop'].includes(spec.expect.task))
        ? { ...spec, job } : spec;
      if (step.report) {
        const state = world.snapshot();
        const task = taskFor(state, world.refs, job);
        const inputs = new Set(state.owners.filter(row => row.task_id === task?.id && row.role === 'owner')
          .map(row => row.seq));
        if (!['running', 'queued'].includes(task?.status) || !jobs.get(job)?.every(key => inputs.has(world.refs[key].seq))) {
          interrupted = 'missing-worker-input';
          break;
        }
      }
      const turn = await handleTurn(world, step, actor, profile, history);
      const { task, target, covers } = step.expect;
      if (task === 'create') jobs.set(target, covers ? [...covers] : [target]);
      if (task === 'route') jobs.get(job).push(...(covers ?? [target]));
      if (step.fixed && !turn.score.pass) throw new Error('Fixture failed: ' + JSON.stringify(turn.score));
      turns.push(turn);
      if (turn.end !== 'settled') break;
    }
    const score = conversationScore(scenario, turns);
    if (interrupted) score.errors.push(interrupted);
    return { id: scenario.id, refs: world.refs, turns, ...score };
  } finally {
    await world.close();
  }
}
