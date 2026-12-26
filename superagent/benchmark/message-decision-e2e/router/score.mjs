// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { isDeepStrictEqual } from 'node:util';
import { hasFact } from './facts.mjs';

function flag(args, name) {
  const i = args.indexOf(name);
  return i < 0 ? '' : args[i + 1];
}

function isDelivery(tool) {
  return tool === 'reply_message' || tool === 'send_message';
}

function assignmentOf(expected) {
  return expected.task === 'create' || expected.task === 'route';
}

function result(errors) {
  const unique = [...new Set(errors)];
  return { pass: unique.length === 0, errors: unique };
}

function delta(before, after) {
  return Array.isArray(before) && Array.isArray(after) && isDeepStrictEqual(after.slice(0, before.length), before)
    ? after.slice(before.length) : null;
}

function destination(args, target, expected, ack) {
  const quote = args.includes('+messages-reply');
  if (quote) {
    if (!ack && expected.tool !== 'reply_message' && !expected.allowQuote) return ['target'];
    const errors = [];
    if (flag(args, '--message-id') !== target.messageId) errors.push('target');
    if (args.includes('--reply-in-thread') !== !!target.threadId) errors.push('thread');
    return errors;
  }
  if ((!ack && expected.tool !== 'send_message') || target.threadId || !args.includes('+messages-send') ||
      flag(args, '--chat-id') !== target.chatId) return ['target'];
  return [];
}

// The simulated IM is the witness for content and destination. Journal
// metadata distinguishes an acknowledgement / report part from a final send.
export function external(expected, refs, before, after) {
  const sent = delta(before.messages, after.messages);
  const rows = delta(before.outbox, after.outbox);
  const unknown = { pass: null, errors: ['missing-delivery-evidence'] };
  if (!sent || !rows) return unknown;
  const delivery = isDelivery(expected.tool);
  const ack = assignmentOf(expected);
  if (!sent.length) return rows.length ? unknown : result(delivery ? ['delivery-count'] : []);
  if (!delivery && !ack) return result(['delivery-count']);
  if (sent.length !== rows.length) return result(['delivery-count']);
  if (rows.some(row => row.status !== 'SENT')) return { pass: null, errors: ['not-sent'] };
  const target = refs[expected.target];
  if (!target || sent.some(args => !Array.isArray(args))) return unknown;
  const errors = sent.flatMap(args => destination(args, target, expected, ack));
  if (ack) {
    if (rows.length !== 1 || !rows[0].interim) errors.push('delivery-count');
    return result(errors);
  }
  if (rows.some((row, i) => !!row.interim !== (i < rows.length - 1))) errors.push('delivery-count');
  const parts = sent.map(args => flag(args, '--text') || flag(args, '--markdown'));
  if (expected.exact) {
    if (parts.length !== 1 || parts[0].trim() !== expected.body) errors.push('content');
  } else if (![expected.body].flat().every(fact => parts.some(part => hasFact(part, fact)))) errors.push('content');
  if (expected.exclude?.some(fact => parts.some(part => hasFact(part, fact)))) errors.push('forbidden-content');
  return result(errors);
}

function effectiveCovers({ tool, input }, refs) {
  if (input.covers) return input.covers;
  if (tool === 'stay_silent') return [input.decision_id];
  const quote = Object.values(refs).find(r => r.messageId === input.message_id);
  return [input.response_to_id ?? quote?.eventId ?? input.decision_id];
}

function coverage(expected, call, refs, before, after, delivery, assignment, aside) {
  const errors = [];
  const covered = new Set(expected.covers ?? [expected.target]);
  if (!assignment) {
    const actual = effectiveCovers(call, refs);
    // A report must answer its origin. It may also settle the user's
    // additions to that same round, never a bystander's remark or another job.
    if (delivery && expected.report && Array.isArray(actual)) {
      const report = after.reports.at(-1);
      const assigned = new Set(after.owners.filter(row => row.role === 'owner' &&
        row.task_id === report?.task_id && row.round === report.round).map(row => row.seq));
      for (const [key, ref] of Object.entries(refs)) {
        if (assigned.has(ref.seq) && actual.includes(ref.eventId)) covered.add(key);
      }
    }
    if (!Array.isArray(actual) || !isDeepStrictEqual(new Set(actual), new Set([...covered].map((k) => refs[k].eventId)))) {
      errors.push('covers');
    }
  }
  for (const [key, ref] of Object.entries(refs)) {
    const prior = before.decisions.find((row) => row.seq === ref.seq);
    const current = after.decisions.find((row) => row.seq === ref.seq);
    if (covered.has(key)) {
      if (current?.outcome !== (delivery ? 'delivered' : 'silent')) errors.push('ledger');
      if (delivery) {
        // The ledger keeps the first delivery, even when the same request
        // receives a clarification question followed by the actual result.
        const by = prior?.outcome === 'delivered' ? prior.covered_by
          : key === expected.fence ? null : refs[expected.fence].eventId;
        if (current?.covered_by !== by) errors.push('covered-by');
      }
    } else if (key === aside) {
      if (current?.outcome !== 'silent') errors.push('unsettled-aside');
    } else if (!isDeepStrictEqual(current, prior)) {
      errors.push('unrelated-decision');
    }
  }
  return result(errors);
}

// Fixtures refer to a task by the first request's key. Real task IDs are
// allocated by the daemon and must never be inferred from a turn index.
export function taskFor(snapshot, refs, job) {
  if (!job) return snapshot.tasks.length === 1 ? snapshot.tasks[0] : undefined;
  return snapshot.tasks.find(t => t.origin_seq === refs[job].seq);
}

// Check the task and its input together. An accepted call can be a no-op
// (duplicate input, stopping a task that already ended).
function taskEffect({ expect: expected, job }, refs, before, after) {
  const create = expected.task === 'create';
  const old = create ? undefined : taskFor(before, refs, job);
  const task = create ? taskFor(after, refs, expected.target) : after.tasks.find(t => t.id === old?.id);
  const added = delta(before.owners, after.owners);
  const same = old && task && task.id === old.id && task.origin_seq === old.origin_seq;
  const errors = [];
  if (after.tasks.length !== before.tasks.length + Number(create)) errors.push('unexpected-task');
  for (const prior of before.tasks) {
    if (expected.task && prior.id === old?.id) continue;
    const now = after.tasks.find(t => t.id === prior.id);
    if (!now || now.round !== prior.round || now.origin_seq !== prior.origin_seq ||
        (prior.status !== 'stopped' && now.status === 'stopped')) errors.push('unexpected-task');
  }
  if (create || expected.task === 'route') {
    const keys = expected.covers ?? [expected.target];
    const round = create ? 1 : old && old.round + Number(old.ended);
    const correct = create ? task && !before.tasks.some(t => t.id === task.id) : same;
    if (!correct || task.ended || task.round !== round) errors.push('task-state');
    if (create && expected.follows !== undefined) {
      const parent = expected.follows === null ? null : taskFor(before, refs, expected.follows)?.id;
      if (task?.parent_id !== parent) errors.push('parent-task');
    }
    if (added?.length !== keys.length) errors.push('assignment-count');
    for (const [i, key] of keys.entries()) {
      const owner = added?.[i];
      if (!owner || owner.task_id !== task?.id || owner.role !== 'owner' || owner.seq !== refs[key].seq || owner.round !== round) {
        errors.push('assignment');
      }
    }
  } else {
    if (added?.length !== 0) errors.push('assignment-count');
    if (expected.task === 'stop') {
      if (!same || old.ended || task.status !== 'stopped' || !task.ended ||
          task.round !== old.round) errors.push('task-stop');
    }
  }
  return result(errors);
}

// Match the actual settlement to the action that made it. A separate
// decision on an interruption can come before or after the report.
function actionEvidence(expected, attempts, report) {
  const accepted = attempts.filter(a => a.ok && !a.duplicate);
  const sends = accepted.filter(a => isDelivery(a.call.tool));
  const silent = accepted.filter(a => a.call.tool === 'stay_silent');
  const final = sends.filter(a => !a.call.input.interim);
  const linked = report?.outbox_id && sends.find(a => a.outboxId === report.outbox_id);
  const action = expected.tool === 'stay_silent'
    ? silent.find(a => a.call.input.task_ids?.includes(report?.task_id)) ?? silent[0]
    : linked || (final.length === 1 && final[0]);
  return { accepted, sends, silent, final, action };
}

export function grade(step, refs, before, after, attempts, end = 'settled') {
  const expected = step.expect;
  const aside = step.during && !expected.covers.includes(step.during.key) ? step.during.key : null;
  const rows = after.outbox.slice(before.outbox.length);
  const report = step.report && after.reports.at(-1);
  const { accepted, sends, silent, final, action } = actionEvidence(expected, attempts, report);
  const { tool, input } = action?.call ?? { input: {} };
  const target = refs[expected.target];
  const delivery = isDelivery(expected.tool);
  const assignment = assignmentOf(expected);
  const actions = [];
  if (end !== 'settled') actions.push(end);
  if (!attempts.at(-1)?.ok) actions.push('refused');
  if (!assignment && tool !== expected.tool && !(expected.allowQuote && tool === 'reply_message')) actions.push('action');
  const tasks = accepted.filter(a => !isDelivery(a.call.tool) && a.call.tool !== 'stay_silent');
  if (tasks.length !== Number(!!expected.task) || final.length !== Number(delivery)) actions.push('action');
  const otherSilent = silent.filter(a => a !== action);
  if (aside && !otherSilent.some(a => a.call.input.decision_id === refs[aside].eventId &&
      !a.call.input.task_ids?.length)) actions.push('unsettled-aside');
  if (otherSilent.some(a => !step.during || a.call.input.decision_id !== refs[step.during.key].eventId ||
      a.call.input.task_ids?.length)) actions.push('action');
  if (sends.length !== rows.length || (assignment && sends.length > 1)) actions.push('delivery-count');
  for (const [i, sent] of sends.entries()) {
    const row = rows[i];
    if (sent.outboxId != null && sent.outboxId !== row?.id) actions.push('attribution');
    if (row?.chat_id !== target?.chatId) actions.push('chat');
    if (row?.inbound_seq !== target?.seq) actions.push('attribution');
    if (!!sent.call.input.interim !== !!row?.interim) actions.push('action');
    if (delivery && sent.call.input.decision_id !== refs[expected.fence].eventId) actions.push('freshness');
    if (delivery && row?.interim && action &&
        !isDeepStrictEqual(new Set(effectiveCovers(sent.call, refs)), new Set(effectiveCovers(action.call, refs)))) {
      actions.push('covers');
    }
  }
  const checks = {
    visible: external(expected, refs, before, after),
    action: result(actions),
    ledger: coverage(expected, { tool, input }, refs, before, after, delivery, assignment, aside),
  };
  if (expected.task || before.tasks.length || after.tasks.length) checks.task = taskEffect(step, refs, before, after);
  if (step.report) {
    const task = taskFor(before, refs, step.job);
    const errors = [];
    const parts = sends.filter(a => a.call.input.interim);
    if (!task || !isDeepStrictEqual(input.task_ids, [task.id]) ||
        parts.some(a => !isDeepStrictEqual(a.call.input.task_ids, [task.id]))) errors.push('task-link');
    if (!report || report.state !== step.report.state || report.task_id !== task?.id ||
        report.round !== task?.round || report.settled_by !== tool ||
        report.outbox_id !== (delivery ? rows.at(-1)?.id : null) ||
        rows.some(row => row.interim && !isDeepStrictEqual(row.reportIds, [report.id]))) errors.push('settlement');
    checks.report = result(errors);
  }
  if (step.during) {
    const stopped = ['stale_decision', 'audience_changed'].includes(attempts[0]?.blocked) && !attempts[0].ok;
    checks.interruption = result(stopped ? [] : ['race-not-blocked']);
  }
  const score = result(Object.values(checks).flatMap(c => c.errors));
  const execution = Object.entries(checks).every(([key, check]) => key === 'visible' || check.pass);
  const stale = after.blocked.slice(before.blocked.length).filter(code => code === 'stale_decision').length;
  const sent = after.messages.length - before.messages.length;
  return { ...score, checks, execution, first: score.pass && attempts.every(a => a.ok && !a.duplicate), stale,
    unexpectedSend: sent > 0 && (!delivery && !assignment || checks.visible.errors.includes('delivery-count')), sent };
}

// The same calculation works on existing observations and fresh trials.
// If a script stopped early, an incomplete conversation cannot prove success.
export function conversationScore(scenario, turns) {
  const evaluated = turns.filter((turn) => !turn.fixed);
  const complete = turns.length === scenario.turns.length;
  const pass = complete && evaluated.length > 0 && evaluated.every((t) => t.score.pass);
  const effects = evaluated.map((t) => t.score.checks.visible.pass);
  const visible = effects.includes(false) ? false : (!complete || !effects.length || effects.includes(null) ? null : true);
  const forced = scenario.turns.some((t) => !t.fixed && t.during);
  return {
    pass, visible, execution: complete && evaluated.length > 0 && evaluated.every(t => t.score.execution),
    first: forced ? null : pass && evaluated.every((t) => t.score.first),
    stale: evaluated.reduce((n, t) => n + t.score.stale, 0),
    errors: [...new Set([...evaluated.flatMap((t) => t.score.errors), ...(!complete ? ['incomplete'] : [])])],
  };
}
