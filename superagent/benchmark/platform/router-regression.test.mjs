// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataset } from './dataset.mjs';
import { prepareRun, runExperiment } from './experiment.mjs';
import { detail, install } from './storage.mjs';
import { root } from './target.mjs';
import { openWorld, validateRouterCall } from '../message-decision-e2e/router/world.mjs';
import { profileFor, routerTools } from '../message-decision-e2e/router/tools.mjs';

const sample = (...cases) => ({ version: 1, id: 'mix', title: 'Mixed tools', cases });
const message = { id: 'message', title: 'Conversation fixture', channel: 'group', turns: [{
  messages: [{ key: 'a', text: '机器人，直接发送 OK' }],
  expect: { tool: 'send_message', target: 'a', body: 'OK', exact: true },
}] };
function decision(id, tool, args, extraTools) {
  return {
    id, title: 'Test case ' + id, kind: 'decision',
    input: { profile: 'router', history: [{ role: 'user', content: 'Check ' + id }], extraTools },
    reference: { tool, input: args }, expect: { anyOf: [{ tool, args: structuredClone(args) }] },
  };
}
const task = decision('route', 'task', {
  action: 'route', task_id: 't1', role: 'context', trigger_ids: ['a'.repeat(32)],
});
const reminder = decision('schedule', 'timer', {
  action: 'create', decision_id: 'b'.repeat(32), title: 'Test', text: 'Run check',
  schedule: { type: 'daily', time: '08:00' }, timezone: 'UTC', delivery: { mode: 'owner' },
}, ['timer', 'get_time']);
const progress = decision('progress', 'send_task_progress', {
  progress_id: 'task-progress:t1:1:1', markdown: '工作中',
}, ['send_task_progress', 'task_list']);

test('additional tools are explicit, unique and available only to a Router decision', () => {
  for (const extraTools of ['timer', ['timer', 'timer'], ['task'], ['bad name'], []]) {
    const c = structuredClone(reminder);
    c.input.extraTools = extraTools;
    assert.throws(() => dataset(sample(c)));
  }
  const conversation = { ...message, input: { extraTools: ['timer'] } };
  assert.throws(() => dataset(sample(conversation)), /Unknown field/);
});

test('the target publishes the full decision menu without expanding the simulator action surface', async t => {
  const decisions = [task, reminder, progress];
  const extra = decisions.flatMap(c => c.input.extraTools ?? []);
  const world = await openWorld({}, extra);
  t.after(() => world.close());
  const profile = await world.profile();
  for (const c of decisions) {
    const { tools } = profileFor(profile, c.input);
    assert.deepEqual(new Set(tools.map(tool => tool.name)), new Set([...routerTools, ...(c.input.extraTools ?? [])]));
    validateRouterCall(tools, c.reference);
  }
  assert.equal((await world.call(reminder.reference)).ok, false);
  assert.equal((await world.call(progress.reference)).ok, false);
});

function prepare(t, ...cases) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'router-set-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  install(home, sample(...cases));
  const run = prepareRun(home, 'mix', 'model', { target: root, ark: true },
    { ARK_EP: 'ep-test', ARK_API_KEY: 'stub' });
  return { home, ...run };
}

test('mixed runs expose no other cases’ tools or labels and reject invalid extra arguments', async t => {
  const cases = [message, task, reminder, progress];
  const { dir, temp, home } = prepare(t, ...cases);
  const requests = [];
  const run = await runExperiment(dir, temp, 'stub', async (_, opts) => {
    const body = JSON.parse(opts.body);
    const c = cases[requests.length];
    requests.push(body);
    const text = body.input.at(-1).content;
    const call = c.reference ? structuredClone(c.reference) : { tool: 'send_message', input: {
      decision_id: text.match(/\bevent=(\w+)/)[1], chat_id: text.match(/\bchat=(\w+)/)[1], markdown: 'OK',
    } };
    if (c === reminder) call.input.timer_id = 'tm_unrelated';
    return Response.json({ output: [{ type: 'function_call', name: call.tool, arguments: JSON.stringify(call.input) }] });
  });
  assert.equal(run.state, 'completed');
  assert.equal(requests.length, cases.length);
  for (const [i, c] of cases.entries()) {
    const body = requests[i];
    assert.deepEqual(new Set(body.tools.map(t => t.name)), new Set([...routerTools, ...(c.input?.extraTools ?? [])]));
    assert(!JSON.stringify(body).includes(c.title));
    if (c.input) assert.deepEqual(body.input.slice(1), c.input.history);
  }
  assert.deepEqual(run.cases.map(c => c.trials[0].pass), [true, true, false, true]);
  const result = detail(home, run.id, reminder.id, 1).result;
  assert.deepEqual(result.errors, ['invalid-arguments']);
  assert.match(result.validationError, /timer_id/);
});

test('a missing target tool or invalid reference anywhere fails before the first request', async t => {
  for (const missing of [true, false]) {
    const bad = structuredClone(reminder);
    if (missing) bad.input.extraTools.push('unpublished_tool');
    else bad.reference.input.timer_id = 'tm_unrelated';
    const { dir, temp } = prepare(t, task, bad);
    let calls = 0;
    const run = await runExperiment(dir, temp, 'stub', () => { calls++; });
    assert.equal(calls, 0);
    assert.equal(run.state, 'failed');
    assert.match(run.error, missing ? /unpublished_tool/ : /schedule.*timer_id/);
  }
});
