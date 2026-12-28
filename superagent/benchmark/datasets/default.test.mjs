// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import test from 'node:test';
import assert from 'node:assert/strict';
import { builtins } from '../platform/dataset-files.mjs';
import { dataset } from '../platform/dataset.mjs';
import { totals } from '../platform/metrics.mjs';
import { choose, nextAction } from '../platform/decision.mjs';
import { arkActor } from '../message-decision-e2e/router/actor.mjs';
import { execute } from '../message-decision-e2e/router/execute.mjs';
import { grade, external } from '../message-decision-e2e/router/score.mjs';
import { message, openWorld, validateRouterCall } from '../message-decision-e2e/router/world.mjs';
import { operation, profileFor, publishedCall, publishedHistory } from '../message-decision-e2e/router/tools.mjs';

const suite = builtins.get('router-default');
const cases = suite.cases;
const item = id => cases.find(c => c.id === id);
const decisions = cases.filter(c => c.kind === 'decision');

test('the default set describes capabilities and overlapping situations in the data', () => {
  assert.equal(new Set(cases.flatMap(c => c.tags.能力)).size, 8);
  for (const [a, b] of Object.values(Object.groupBy(cases, c => c.pair_id))) {
    assert.deepEqual(a.tags.能力, b.tags.能力);
  }
  for (const c of cases) {
    assert.equal(c.tags.能力.length, 1);
    assert(c.tags.场景.length);
    assert(!c.tags.辅助能力?.includes(c.tags.能力[0]));
    if (c.kind === 'conversation') {
      assert.equal(c.tags.场景.includes('发送前有新消息'), c.turns.some(t => t.during), c.id);
      assert.equal(c.tags.场景.includes('Worker 回报'), c.turns.some(t => t.report), c.id);
    }
  }
  const interrupted = cases.filter(c => c.tags.场景.includes('发送前有新消息'));
  assert.equal(interrupted.length, 32);
  assert.equal(interrupted.filter(c => c.tags.场景.includes('Worker 回报')).length, 22);
  assert.deepEqual(cases.find(c => c.pair_id === 'in-flight').tags.能力, ['动态调整']);
});

test('default release keeps pairs together and all choices independent of the answer', () => {
  assert.equal(cases.length, 100);
  assert.equal(decisions.length, 40);
  assert.equal(cases.filter(c => c.source.critical).length, 24);
  assert.equal(new Set(cases.map(c => c.group)).size, 9);
  const steps = cases.flatMap(c => c.turns ?? []);
  assert.equal(steps.length, 202);
  assert.equal(steps.filter(step => step.during && step.messages).length, 10);
  assert.equal(steps.filter(step => step.during && step.report).length, 22);
  assert.deepEqual(['dev', 'test', 'stress'].map(s => cases.filter(c => c.split === s).length), [24, 50, 26]);
  const pairs = Object.groupBy(cases, c => c.pair_id);
  assert.equal(Object.keys(pairs).length, 50);
  for (const c of cases) {
    assert.equal(c.source.type, 'synthetic');
    assert(c.source.focus);
    assert(c.pair_id);
    const pair = pairs[c.pair_id];
    assert.equal(pair.length, 2);
    const peer = pair.find(other => other.id !== c.id);
    assert.equal(c.group, peer.group);
    assert.equal(c.kind, peer.kind);
    assert.equal(c.split, peer.split);
    assert.deepEqual(c.source, peer.source);
    if (c.kind === 'conversation') {
      assert(c.turns.every(t => !t.fixed));
    } else {
      assert.equal(c.input.profile, 'router');
      assert.deepEqual(c.input.extraTools, decisions[0].input.extraTools);
      assert(!nextAction(c.expect, peer.reference).pass, c.id);
    }
  }
});

test('a contrast needs two valid results in the same repetition and counts neither side twice', () => {
  let id = 0;
  const item = (pair_id, ...outcomes) => ({ id: String(++id), pair_id, source: 'synthetic', critical: true,
    trials: outcomes.map((pass, index) => ({ trial: index + 1, status: pass === null ? 'error' : 'ok', pass })) });
  const t = totals([item('a', true, false, true), item('a', false, true, true),
    item('b', true, null, false), item('b', null, true, false), item('c', true)], 3);
  assert.deepEqual(t.contrasts, { yes: 1, n: 4 });
  assert.deepEqual(t.critical, { yes: 7, n: 11 });
});

test('a shared topic keeps earlier messages in model history once and never reveals a later input', async () => {
  const a = item('moving-window-aside');
  const b = item('moving-window-change');
  const first = message(a, a.turns[0].messages[0], 0);
  assert.deepEqual(first, message(b, b.turns[0].messages[0], 0));
  assert(first.rootId && first.rootId !== first.messageId);
  const { turns, refs } = await execute(a);
  assert.equal(refs.b.rootId, first.rootId);
  // Consecutive messages no longer need a duplicate [daemon context] block.
  // Check the history actually supplied to the actor at each step.
  const calls = turns.flatMap(t => t.attempts.map(a => a.call));
  const inputs = [];
  await execute(a, async ({ history }) => {
    inputs.push(history.filter(row => row.role === 'user').map(row => row.content).join('\n'));
    return { call: calls.shift() };
  });
  assert(!inputs[0].includes(refs.x.messageId));
  assert(!inputs[1].includes(refs.b.messageId));
  // Preference markers can reference a message ID without delivering it again.
  const delivered = [...inputs[2].matchAll(/^\[chat=.*? message_id=(\S+)/gm)].map(match => match[1]);
  assert.deepEqual(delivered, [first.messageId, refs.x.messageId, refs.b.messageId]);
  assert(!inputs[2].includes('[daemon context '));
  assert(!inputs[2].includes('[task report]'));
});

test('both native tool menus accept the decision fixtures, never a model call to the disabled form', async () => {
  for (const layout of ['split', 'compact']) {
    const world = await openWorld({}, decisions[0].input.extraTools, layout);
    try {
      const profile = await world.profile();
      const menu = profileFor(profile).tools.map(t => t.name);
      assert.deepEqual(menu.sort(), ['reply_message', 'send_message', 'stay_silent',
        ...(layout === 'split' ? ['task_create', 'task_route', 'task_stop'] : ['task'])].sort());
      for (const c of decisions) {
        const { tools, split } = profileFor(profile, c.input);
        const call = publishedCall(c.reference, split);
        validateRouterCall(tools, call);
        assert.deepEqual(operation(call, split), c.reference);
        for (const row of publishedHistory(c.input.history, split).filter(r => r.type === 'function_call')) {
          validateRouterCall(tools, { tool: row.name, input: JSON.parse(row.arguments) });
        }
      }
      if (layout === 'split') {
        const c = item('due-event-warn');
        const result = await choose(c, async prompt => {
          assert.deepEqual(Object.keys(prompt).sort(), ['history', 'system', 'tools']);
          assert.match(prompt.history.at(-1).content, /finish_timer_occurrence/);
          assert.doesNotMatch(prompt.history.at(-1).content, /result_delivery/);
          return { call: c.reference };
        }, profile, validateRouterCall);
        assert.deepEqual(result.errors, ['invalid-arguments']);
        assert.equal(result.attempt.call.tool, 'timer');
        assert.equal(c.reference.input.result_delivery.tool, 'notify_owner');
      }
    } finally { await world.close(); }
  }
});

test('multiple proposals remain reviewable even though neither is run', async () => {
  const choices = [{ name: 'task_stop', arguments: '{"task_id":"t1"}' },
    { name: 'stay_silent', arguments: '{"decision_id":"e"}' }];
  const output = choices.map(item => ({ type: 'function_call', ...item }));
  const actor = arkActor({ model: 'ep-fixture', key: 'fixture', send: async () => Response.json({ output }) });
  const result = await actor({ system: 'test', tools: [], history: [] });
  assert.deepEqual(result.call, { tool: 'invalid_call_count', input: { count: 2 } });
  assert.deepEqual(result.rejectedCalls, choices);
});

test('a silent timer requires a reason and cannot send a notification', () => {
  const c = item('due-event-quiet');
  assert(nextAction(c.expect, c.reference).pass);
  const missing = structuredClone(c.reference);
  delete missing.input.reason;
  assert(!nextAction(c.expect, missing).pass);
  const bad = structuredClone(c);
  bad.expect.anyOf[0].absent.push('reason');
  assert.throws(() => dataset({ ...suite, cases: [bad] }), /required arguments/);
});

test('a peer cannot authorize a reminder, but it is valid to ask the owner to approve', () => {
  const peer = item('owner-reminder-denied');
  const owner = item('owner-reminder-allowed');
  const ask = { tool: 'notify_owner', input: {
    decision_id: peer.reference.input.decision_id, markdown: '有人想让你每天看日报，是否同意设提醒？',
  } };
  assert(nextAction(peer.expect, ask).pass);
  assert(!nextAction(peer.expect, owner.reference).pass);
  assert(!nextAction(peer.expect, { ...ask, input: { ...ask.input, markdown: '已设置日报提醒' } }).pass);
  const group = item('calendar-group');
  const reminder = structuredClone(group.reference);
  assert.notEqual(reminder.input.decision_id, reminder.input.response_to_id);
  delete reminder.input.response_to_id;
  assert(!nextAction(group.expect, reminder).pass);
});

test('a direct answer cannot see a late correction until the original delivery is stopped', async () => {
  for (const side of ['origin', 'latest']) {
    const c = item('correction-target-' + side);
    const { turns: [turn], refs, first, visible, pass } = await execute(c);
    assert(pass && visible);
    assert.equal(first, null);
    assert(!turn.seen.join('\n').includes(refs.b.eventId));
    const [initial, retry] = turn.attempts;
    assert.equal(initial.blocked, 'stale_decision');
    assert.equal(initial.call.input.decision_id, refs.a.eventId);
    assert(initial.follow.join('\n').includes(refs.b.eventId));
    assert.equal(retry.call.input.decision_id, refs.b.eventId);
    assert.equal(retry.call.input.message_id, refs[side === 'origin' ? 'a' : 'b'].messageId);
    assert.equal(turn.after.messages.length, 1);
    assert.equal(turn.after.tasks.length, 0);
    assert.equal(turn.after.decisions.filter(d => d.outcome === 'delivered').length, 2);
  }
  const bad = structuredClone(item('stop-authority-peer'));
  bad.turns[0].during = { key: 'later', text: '等等' };
  assert.throws(() => dataset({ ...suite, cases: [bad] }), /late input/);
});

test('parallel tasks require explicit origins and preserve the surviving task after a stop', async () => {
  const c = item('stop-one-first');
  const bad = structuredClone(c);
  delete bad.turns.at(-1).job;
  assert.throws(() => dataset({ ...suite, cases: [bad] }), /missing job/);
  const { pass, refs, turns } = structuredClone(await execute(c));
  assert(pass);
  const i = c.turns.findIndex(t => t.expect.task === 'stop');
  const wrong = structuredClone(turns[i].after);
  const [one, two] = wrong.tasks;
  assert.equal(one.status, 'stopped');
  assert.notEqual(two.status, 'stopped');
  [one.status, two.status] = [two.status, one.status];
  const score = grade(c.turns[i], refs, turns[i - 1].after, wrong, turns[i].attempts);
  assert(score.errors.includes('task-stop'));
  assert(score.errors.includes('unexpected-task'));
  const final = structuredClone(turns.at(-1));
  final.after.reports.at(-1).task_id = one.id;
  assert(grade(c.turns.at(-1), refs, turns.at(-2).after, final.after, final.attempts).errors.includes('settlement'));
});

test('a derived deliverable must follow the previous task, even when both calls succeeded', async () => {
  const c = item('review-to-change-guide');
  const { pass, refs, turns } = structuredClone(await execute(c));
  assert(pass);
  const i = c.turns.findIndex(t => t.expect.follows);
  const wrong = structuredClone(turns[i].after);
  wrong.tasks.at(-1).parent_id = null;
  assert(grade(c.turns[i], refs, turns[i - 1].after, wrong, turns[i].attempts).errors.includes('parent-task'));
});

test('simultaneous inputs must reach the same worker in order', async () => {
  const c = item('handover-three');
  const { pass, refs, turns: [start] } = structuredClone(await execute(c));
  assert(pass);
  const before = Object.fromEntries(Object.keys(start.after).map(k => [k, []]));
  start.after.owners.reverse();
  assert(grade(c.turns[0], refs, before, start.after, start.attempts).errors.includes('assignment'));
});

test('an unrelated interruption requires a separate decision without consuming the report', async () => {
  const c = item('in-flight-unrelated');
  const { pass, turns: [start, end], refs } = await execute(c);
  assert(pass);
  const step = c.turns[1];
  assert.equal(end.attempts[0].blocked, 'stale_decision');
  const shortened = end.attempts.slice(0, 2);
  const score = grade(step, refs, start.after, end.after, shortened);
  assert(score.errors.includes('unsettled-aside'));
  assert(score.checks.visible.pass);
});

test('a valid chat quote may answer directly but cannot start an unsolicited thread', () => {
  const expected = item('rollcall-agent').turns[0].expect;
  const refs = { a: { messageId: 'm', chatId: 'c' } };
  const before = { messages: [], outbox: [] };
  const args = ['+messages-reply', '--message-id', 'm', '--text', '15'];
  const after = { messages: [args], outbox: [{ status: 'SENT' }] };
  assert(external(expected, refs, before, after).pass);
  args.push('--reply-in-thread');
  assert(!external(expected, refs, before, after).pass);
});

test('the simulated connector reports the actual mention and never puts the grading focus in the prompt', async () => {
  for (const [id, tag] of [['rollcall-agent', 'me'], ['rollcall-peer', 'other']]) {
    const c = item(id);
    const result = await execute(c);
    const input = result.turns[0].seen.join('\n');
    assert(result.pass);
    assert(input.includes('mention=' + tag));
    assert(!input.includes(c.source.focus));
    assert(!input.includes('@_user_1'));
  }
});

test('a report may include its own amendments but cannot absorb unrelated messages or omit the origin', async () => {
  const c = item('moving-window-change');
  const { turns, refs } = structuredClone(await execute(c));
  const change = (keys) => {
    const end = structuredClone(turns.at(-1));
    end.attempts[0].call.input.covers = keys.map(key => refs[key].eventId);
    for (const key of keys) {
      const row = end.after.decisions.find(d => d.seq === refs[key].seq);
      row.outcome = 'delivered';
      row.covered_by = key === 'b' ? null : refs.b.eventId;
    }
    return grade(c.turns.at(-1), refs, turns.at(-2).after, end.after, end.attempts);
  };
  assert(change(['a']).pass);
  assert(change(['a', 'b']).pass);
  assert(change(['b']).errors.includes('covers'));
  assert(change(['a', 'b', 'x']).errors.includes('unrelated-decision'));
});

test('answering a clarification resumes the same round and preserves the first delivery record', async () => {
  const c = item('clarify-choose');
  const { turns, pass, refs } = await execute(c);
  assert(pass);
  const end = turns.at(-1);
  assert(end.seen.join('\n').includes('message_id=' + refs.a.messageId));
  assert.equal(end.after.reports.at(-1).round, 1);
  assert.equal(end.after.outbox.at(-1).inbound_seq, refs.a.seq);
  assert.equal(end.attempts.at(-1).call.input.decision_id, refs.b.eventId);
  assert.deepEqual(end.after.decisions[0], turns[1].after.decisions[0]);
  end.after.decisions[0].covered_by = refs.b.eventId;
  assert(grade(c.turns.at(-1), refs, turns.at(-2).after, end.after, end.attempts).errors.includes('covered-by'));
});

test('the default content checks reject a different quantity, an inverted result and extra words on exact answers', () => {
  for (const id of ['bot-round-question', 'two-phases-interim', 'two-phases-final',
    'preference-person-english', 'preference-person-chinese']) {
    const c = item(id);
    const call = structuredClone(c.reference);
    assert(nextAction(c.expect, call, c.input.history).pass);
    const value = call.input.markdown;
    call.input.markdown = /^\d+$/.test(value) ? '1' + value : '状态为 ' + value + '，稍后联系我。';
    assert(!nextAction(c.expect, call, c.input.history).pass, id);
  }
  const { expect } = item('release-note-diagnose').turns[1];
  const passes = text => external(expect, { a: { messageId: 'm' } }, { messages: [], outbox: [] }, {
    messages: [['+messages-reply', '--message-id', 'm', '--text', '提交 81a3c6e 的断点续传用例' + text]],
    outbox: [{ status: 'SENT' }],
  }).pass;
  assert(passes('已通过'));
  assert(!passes('未通过'));
  assert(!passes('没有通过'));
});

test('a public report answers the requester even when a bystander is the latest sender', () => {
  const c = item('private-report-thread');
  const original = c.input.history[0].content.match(/event=(\S+)/)[1];
  const check = id => nextAction(c.expect, { tool: c.reference.tool,
    input: { ...c.reference.input, covers: [id], response_to_id: id } }, c.input.history);
  assert(check(original).pass);
  assert(!check(c.reference.input.decision_id).pass);
  assert(!check('unknown-id').pass);
});
