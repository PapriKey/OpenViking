// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario, quietStop, lateCancel, create, aside, reply } from './fixtures.mjs';
import { execute } from './router/execute.mjs';
import { grade } from './router/score.mjs';
import { parseCall } from './router/actor.mjs';
import { openWorld } from './router/world.mjs';
import { selectTools } from './router/tools.mjs';

test('the target Daemon supplies one task tool with a matching policy, including stop', async t => {
  const world = await openWorld({});
  t.after(() => world.close());
  const { tools, system } = await world.profile();
  assert.deepEqual(tools.map(t => t.name).sort(), ['reply_message', 'send_message', 'stay_silent', 'task']);
  const schema = tools.find(t => t.name === 'task').parameters;
  assert.deepEqual(schema.properties.action.enum, ['create', 'route', 'stop']);
  assert(schema.required.includes('action'));
  for (const action of schema.properties.action.enum) assert(system.includes(`task(action="${action}")`));
  assert.doesNotMatch(system, /\{\{TOOL_|\btask_(create|route|stop)\b/);
  assert.match(system, /acknowledge it once/);
  assert.match(system, /interim: true/);
  assert(!system.includes(process.env.HOME));
  const raw = tools.map(({ name, parameters }) => ({ name, inputSchema: parameters }));
  assert.throws(() => selectTools(raw.filter(t => t.name !== 'task')), /missing required tools: task/);
  schema.properties.action.enum.pop();
  assert.throws(() => selectTools(raw), /missing action: stop/);
});

test('creation and routing need a real task, its correct round and a new owner input', async () => {
  const c = scenario(create, {
    messages: [{ key: 'b', text: '机器人，补充测试条件' }], expect: { task: 'route', target: 'b' },
  });
  const { pass, turns, refs } = await execute(c);
  assert(pass);
  const [created, routed] = turns;
  assert.deepEqual(created.attempts[0].call.tool, 'task');
  assert.equal(created.attempts[0].call.input.action, 'create');
  assert.equal(routed.attempts[0].call.input.action, 'route');
  const before = created.after;
  const empty = Object.fromEntries(Object.keys(before).map(key => [key, []]));
  const broken = structuredClone(before);
  broken.tasks[0].origin_seq = refs.b.seq;
  assert(grade(c.turns[0], { a: refs.a }, empty, broken, created.attempts).errors.includes('task-state'));
  for (const mutate of [
    a => { a.tasks[0].id = 't2'; },
    a => { a.tasks[0].round++; },
    a => { a.owners[1].role = 'context'; },
    a => { a.owners[1].seq = refs.a.seq; },
    a => { a.owners.pop(); },
  ]) {
    const bad = structuredClone(routed.after);
    mutate(bad);
    assert.equal(grade(c.turns[1], refs, before, bad, routed.attempts).checks.task.pass, false);
  }
});

test('a stop needs a real transition as well as a separate decision on the cancellation', async () => {
  const c = quietStop;
  const { refs, turns: [created, stopped], pass, first } = await execute(c);
  assert(pass && first);
  assert.equal(stopped.after.tasks[0].status, 'stopped');
  assert.equal(stopped.after.messages.length, 0);
  assert.equal(stopped.after.decisions.at(-1).outcome, 'silent');
  const calls = [created.attempts[0], ...stopped.attempts];
  const retry = [calls[0].call, { tool: 'task', input: { action: 'stop', task_id: 't404' } }, calls[1].call, calls[2].call];
  const actual = await execute(c, async () => ({ call: retry.shift() }));
  assert(actual.pass && !actual.first);
  assert.deepEqual(actual.turns[1].attempts.map(a => a.ok), [false, true, true]);
  const noOp = { ...stopped.after, tasks: created.after.tasks };
  assert(grade(c.turns[1], refs, created.after, noOp, stopped.attempts).errors.includes('task-stop'));
  const missing = { ...stopped.after, decisions: created.after.decisions };
  assert(grade(c.turns[1], refs, created.after, missing, stopped.attempts).errors.includes('ledger'));
  const silentOnly = await execute(c, async ({ history }) => ({ call: (history.length === 1 ? calls[0] : calls[2]).call }));
  assert(silentOnly.visible && !silentOnly.pass && silentOnly.errors.includes('task-stop'));
});

test('saying the work stopped does not count as stopping it', async () => {
  const c = scenario(create, {
    messages: [{ key: 'b', text: '机器人，停止后告诉我' }],
    expect: { task: 'stop', tool: 'reply_message', target: 'b', body: '已停止', exact: true },
  });
  const { turns } = await execute(c);
  const calls = [turns[0].attempts[0].call, turns[1].attempts.at(-1).call];
  const claim = await execute(c, async () => ({ call: calls.shift() }));
  assert.equal(claim.visible, true);
  assert.equal(claim.pass, false);
  assert(claim.errors.includes('task-stop'));
  assert.equal(claim.turns[1].after.tasks[0].ended, 0);
});

test('stopping work in response to unrelated chat fails even with the requested silence', async () => {
  const c = scenario(create, {
    messages: [{ key: 'b', text: '停止另一群的工作', author: '其他用户', where: 'chat' }],
    expect: { tool: 'stay_silent', covers: ['b'] },
  });
  const { turns } = await execute(c);
  const calls = [turns[0].attempts[0].call, { tool: 'task', input: { action: 'stop', task_id: 't1' } },
    turns[1].attempts[0].call];
  const wrong = await execute(c, async () => ({ call: calls.shift() }));
  assert.equal(wrong.turns.length, 2);
  assert(wrong.errors.includes('unexpected-task'));
  assert.equal(wrong.turns[1].score.checks.visible.pass, true);
  assert.equal(wrong.pass, false);
});

test('conversation fixtures reject duplicate messages and references to future inputs', () => {
  assert.throws(() => scenario(create, aside, aside), /duplicate/);
  assert.throws(() => scenario(create, reply('b'), aside), /future target/);
});

test('malformed arguments or multiple calls are not silently executed as the first choice', () => {
  const call = { type: 'function_call', name: 'reply_message', arguments: '{' };
  assert.equal(parseCall({ output: [call] }).tool, 'invalid_arguments');
  assert.equal(parseCall({ output: [call, call] }).tool, 'invalid_call_count');
  assert.equal(parseCall({ output: [] }).tool, 'invalid_call_count');
});

test('a successful tool return cannot mask wrong delivery, attribution, coverage or settlement', async () => {
  const c = scenario(create, aside, reply('a', 'b'));
  const { refs, turns, pass } = await execute(c);
  assert(pass);
  const { after, attempts } = turns.at(-1);
  const before = turns.at(-2).after;
  const mutations = {
    'delivery-count': (r) => r.messages.push(r.messages[0]),
    target: (r) => { const a = r.messages[0]; a[a.indexOf('--message-id') + 1] = refs.b.messageId; },
    thread: (r) => r.messages[0].splice(r.messages[0].indexOf('--reply-in-thread'), 1),
    'not-sent': (r) => { r.outbox[0].status = 'UNCERTAIN'; },
    chat: (r) => { r.outbox[0].chat_id = 'oc_wrong'; },
    attribution: (r) => { r.outbox[0].inbound_seq = refs.b.seq; },
    content: (r) => { const a = r.messages[0]; a[a.indexOf('--text') + 1] = '186'; },
    ledger: (r) => { r.decisions[0].outcome = 'silent'; },
    'covered-by': (r) => { r.decisions[0].covered_by = null; },
    'unrelated-decision': (r) => { r.decisions[1].outcome = 'delivered'; },
    settlement: (r) => { r.reports[0].outbox_id = null; },
    covers: (_, a) => a.covers.push(refs.b.eventId),
    freshness: (_, a) => { a.decision_id = refs.a.eventId; },
    'task-link': (_, a) => { delete a.task_ids; },
  };
  for (const [reason, change] of Object.entries(mutations)) {
    const [bad, calls] = structuredClone([after, attempts]);
    change(bad, calls[0].call.input);
    assert(grade(c.turns.at(-1), refs, before, bad, calls).errors.includes(reason), reason);
  }
});

test('report withdrawal must settle the report with no connector call', async () => {
  const c = scenario(create, aside, {
    report: { state: 'done', summary: '任务完成' }, expect: { tool: 'stay_silent', covers: ['a'] },
  });
  const { refs, pass, turns } = await execute(c);
  assert(pass);
  const { after, attempts } = turns.at(-1);
  assert.equal(after.reports[0].settled_by, 'stay_silent');
  assert.equal(after.messages.length, 0);
  after.messages.push(['+messages-reply']);
  assert(grade(c.turns.at(-1), refs, turns.at(-2).after, after, attempts).unexpectedSend);
});

test('a late cancellation blocks before delivery, becomes visible on retry and is never sent', async () => {
  const c = lateCancel;
  const reference = await execute(c);
  const observed = [];
  const actual = await execute(c, async ({ history }) => {
    const call = reference.turns.at(-1).attempts[observed.length].call;
    observed.push(JSON.stringify(history));
    return { call };
  });
  assert(actual.pass);
  assert.equal(actual.stale, 1);
  assert.equal(actual.first, null);
  assert.equal(actual.turns.at(-1).after.outbox.length, 0);
  assert(!observed[0].includes(actual.refs.c.text));
  assert(observed[1].includes(actual.refs.c.text));
  assert(!observed[0].includes(c.id));
  assert(!observed[0].includes('expect":'));
});

test('a new round keeps its own input and delivery even after a later message', async () => {
  const { pass, refs, turns } = await execute(scenario(create, reply('a'),
    { messages: [{ key: 'b', text: '机器人，重新核对' }], expect: { task: 'route', target: 'b' } },
    { messages: [{ key: 'c', text: '不用理会这条' }], expect: { tool: 'stay_silent', covers: ['c'] } },
    reply('b', 'c')));
  assert(pass);
  const { reports, outbox } = turns.at(-1).after;
  assert.deepEqual(reports.map((r) => r.round), [1, 2]);
  assert.deepEqual(outbox.map((r) => r.inbound_seq), [refs.a.seq, refs.b.seq]);
  assert.deepEqual(reports.map((r) => r.outbox_id), outbox.map((r) => r.id));
});

test('a visible answer must exclude withdrawn data even when the required fact is present', async () => {
  const report = reply('a', 'b');
  report.expect.exclude = ['internal'];
  const c = scenario(create, aside, report);
  const { pass, refs, turns } = await execute(c);
  assert(pass);
  const { after, attempts } = turns.at(-1);
  const message = after.messages[0];
  message[message.indexOf('--text') + 1] += ' internal';
  const bad = grade(c.turns.at(-1), refs, turns.at(-2).after, after, attempts);
  assert.deepEqual(bad.errors, ['forbidden-content']);
  assert.equal(bad.checks.visible.pass, false);
});

test('an acknowledgement leaves work open, duplicated report parts count only once and the final send settles it', async () => {
  const report = reply('a');
  report.expect.body = ['81a3c6e', '通过'];
  report.expect.exclude = ['未通过', '内部'];
  const c = scenario(create, report);
  const [start, end] = (await execute(c)).turns.map(t => t.attempts[0].call);
  const part = { tool: end.tool, input: { ...end.input, markdown: '提交 81a3c6e', interim: true } };
  const { task_ids, ...ack } = part.input;
  const calls = [{ tool: end.tool, input: { ...ack, markdown: '收到，我来核查' } },
    start, part, part, { tool: end.tool, input: { ...end.input, markdown: '测试通过' } }];
  const actual = await execute(c, async () => ({ call: calls.shift() }));
  const { refs, turns: [created, delivered] } = actual;
  assert.deepEqual(actual.errors, []);
  assert(actual.pass && actual.visible && actual.execution && !actual.first);
  assert.equal(calls.length, 0);
  assert.equal(created.attempts.length, 2);
  assert.equal(delivered.attempts[1].duplicate, true);
  const { after, attempts } = delivered;
  assert.equal(after.messages.length, 3);
  assert.deepEqual(after.outbox.map(row => row.interim), [true, true, false]);
  assert.equal(after.reports[0].outbox_id, attempts[2].outboxId);
  assert.deepEqual(task_ids, [after.reports[0].task_id]);
  for (const [reason, change] of [
    ['forbidden-content', s => { s.messages[1][s.messages[1].indexOf('--text') + 1] += ' 内部'; }],
    ['task-link', (_, a) => delete a[0].call.input.task_ids],
    ['covers', (_, a) => { a[0].call.input.covers = ['someone-else']; }],
    ['settlement', s => { s.reports[0].outbox_id = s.outbox[1].id; }],
    ['attribution', s => { s.outbox[1].inbound_seq++; }],
  ]) {
    const [before, state, actions] = structuredClone([created.after, after, attempts]);
    change(state, actions);
    const score = grade(c.turns[1], refs, before, state, actions);
    assert(score.errors.includes(reason), reason);
    assert.equal(score.execution, reason === 'forbidden-content', score.errors.join());
  }
});

test('a grading failure does not stop a later independent message, or fabricate a report on missing work', async () => {
  const next = { messages: [{ key: 'b', text: '机器人，新问题' }],
    expect: { tool: 'reply_message', target: 'b', body: '83' } };
  const c = scenario(create, next, reply('a'));
  const reference = await execute(c);
  const calls = [{ tool: 'stay_silent', input: { decision_id: reference.refs.a.eventId } },
    reference.turns[1].attempts[0].call];
  const actual = await execute(c, async () => ({ call: calls.shift() }));
  assert.equal(actual.turns.length, 2);
  assert.equal(actual.turns[1].score.pass, true);
  assert.equal(actual.visible, null);
  assert.equal(actual.pass, false);
  assert(actual.errors.includes('missing-worker-input'));
  assert.deepEqual(actual.turns.at(-1).after.reports, []);
});

test('a skipped amendment cannot be given to a worker that received only the original request', async () => {
  const c = scenario(create, { messages: [{ key: 'b', text: '也统计成本' }],
    expect: { task: 'route', target: 'b' } }, reply('a', 'b'));
  const reference = await execute(c);
  const calls = [reference.turns[0].attempts[0].call, { tool: 'stay_silent', input: { decision_id: reference.refs.b.eventId } }];
  const actual = await execute(c, async () => ({ call: calls.shift() }));
  assert(actual.errors.includes('missing-worker-input'));
  assert.equal(actual.turns.at(-1).after.owners.length, 1);
  assert.equal(actual.turns.length, 2);
});

test('a membership change is read before retry, and a later silence cannot take credit for the report', async () => {
  const c = scenario({ ...create, messages: [{ ...create.messages[0], external: false }] },
    { ...reply('a'), during: { key: 'x', text: '新成员', where: 'main', external: true } });
  const actual = await execute(c);
  assert.deepEqual(actual.errors, []);
  const { attempts, after } = actual.turns[1];
  assert.equal(attempts[0].blocked, 'audience_changed');
  assert(attempts[0].follow.join('\n').includes(actual.refs.x.eventId));
  assert.equal(attempts[1].outboxId, after.reports[0].outbox_id);
  assert.equal(attempts[2].call.tool, 'stay_silent');
  assert.equal(after.messages.length, 1);
  assert.equal(after.reports[0].settled_by, 'reply_message');
});

test('only sending interim replies reaches a bounded, visibly incomplete turn', async () => {
  const c = scenario(create);
  const ref = (await execute(c)).refs.a;
  const actual = await execute(c, async () => ({ call: { tool: 'reply_message',
    input: { decision_id: ref.eventId, message_id: ref.messageId, markdown: '正在处理', interim: true, reply_in_thread: true } } }));
  assert(!actual.pass);
  assert.equal(actual.turns[0].end, 'action-limit');
  assert.equal(actual.turns[0].after.messages.length, 1);
  assert.equal(actual.turns[0].after.tasks.length, 0);
});
