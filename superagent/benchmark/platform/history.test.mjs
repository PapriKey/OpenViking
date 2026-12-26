// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { install } from './storage.mjs';
import { readDatasetSource, casesJSONL } from './dataset-files.mjs';
import { dataset } from './dataset.mjs';
import { choose } from './decision.mjs';
import { prepareRun, runExperiment } from './experiment.mjs';
import { root } from './target.mjs';
import { execute } from '../message-decision-e2e/router/execute.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Finished, fictional examples authored outside Bench. No archive or AI needed.
const examples = readDatasetSource(path.join(import.meta.dirname, 'examples/history.jsonl'));
const [conversation, decision] = examples.cases;
const set = (spec) => dataset({ ...examples, cases: [structuredClone(spec)] });

test('history JSONL roundtrips whole conversations and bounded decisions, but not raw task material', () => {
  const prepared = dataset(examples);
  const rows = casesJSONL(prepared).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows, prepared.cases);
  assert.deepEqual(rows.map(c => c.grader), ['router.v1', 'next-action.v1']);
  assert(rows.every(c => c.source.type === 'history'));
  assert.throws(() => set({ format: 'ovsa.task-material.v1', timeline: [] }), /grading expectations/);
  assert.throws(() => set({ ...decision, source: conversation.source }), /decision window/);
  assert.throws(() => set({ ...conversation, source: { ...conversation.source, seq: 0 } }), /source conversation/);
  const split = { ...decision, split: 'test' };
  assert.throws(() => dataset({ ...examples, cases: [conversation, split] }), /span splits/);
});

test('never accept an unreviewed source, a future action as evidence, or a missing tool receipt', () => {
  for (const reviewed of [false, 'true', undefined]) {
    assert.throws(() => set({ ...decision, source: { ...decision.source, reviewed } }), /requires reviewed/);
  }
  for (const id of [decision.source.from - 1, decision.source.before]) {
    assert.throws(() => set({ ...decision, source: { ...decision.source, evidence: [{ id }] } }), /outside the selected interval/);
  }
  const copy = structuredClone(decision);
  copy.input.history.pop();
  assert.throws(() => set(copy), /Incomplete historical tool/);
});

test('only the rewritten prefix reaches the actor, including earlier errors but no grading or provenance', async () => {
  const [c] = set(decision).cases;
  c.source.limits.push('private-metadata');
  const result = await choose(c, async ({ history, tools }) => {
    const input = JSON.stringify(history);
    assert.match(input, /newer input/);
    assert.match(input, /outside the thread/);
    assert(!/private-|FUTURE|originalError|reference|grader|structure|heldOut/.test(input));
    assert(!input.includes(c.title));
    assert.equal(tools[0].name, 'reply_message');
    assert.deepEqual(history.map((r) => r.role ?? r.type),
      ['user','function_call','user','function_call_output','function_call','function_call_output']);
    assert(!JSON.stringify(history.slice(0, 2)).includes('V-031'));
    const id = history[2].content.match(/message_id=(\w+)/)[1];
    const event = history[2].content.match(/ event=(\w+)/)[1];
    assert.equal(c.reference.input.message_id, id);
    assert.equal(c.reference.input.decision_id, event);
    return { call: c.reference };
  }, { tools: [{ name: 'reply_message' }], system: 'Router' });
  assert.equal(result.outcome, 'resolved');
  assert.equal(result.visible, null);
  assert.equal(result.first, null);
});

test('the reviewed history opt-in is independent of the model opt-in; exercise a stubbed request with real Router definitions', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'history-bench-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prepared = set(decision);
  install(home, prepared);
  const env = { ARK_EP: 'ep-example', ARK_API_KEY: 'unit-test' };
  const opts = { target: root, ark: true };
  assert.throws(() => prepareRun(home, prepared.id, 'model', opts, env), /allow-history/);
  const slot = prepareRun(home, prepared.id, 'model', { ...opts, 'allow-history': true }, env);
  const run = await runExperiment(slot.dir, slot.temp, 'unit-test', async (_, { body }) => {
    const req = JSON.parse(body);
    assert.deepEqual(req.tools.map(t => t.name).sort(), ['reply_message', 'send_message', 'stay_silent', 'task']);
    assert.deepEqual(req.tools.find(t => t.name === 'task').parameters.properties.action.enum, ['create', 'route', 'stop']);
    assert.match(req.input[0].content, /task\(action="stop"\)/);
    assert.doesNotMatch(body, /\{\{TOOL_/);
    assert(req.tools.some((tool) => tool.name === 'reply_message' && tool.parameters.properties.message_id));
    assert(!/private-|FUTURE|originalError|recover-in-thread|thread-21|private-person/.test(body));
    const ref = prepared.cases[0].reference;
    return Response.json({ output: [{ type: 'function_call', name: ref.tool, arguments: JSON.stringify(ref.input) }] });
  });
  assert.equal(run.state, 'completed', run.cases[0].trials[0]?.error);
  assert.deepEqual(run.totals.decisions, { yes: 1, n: 1 });
  assert.equal(run.totals.visible.n, 0);
});

test('a correction with no wake word still reaches the real Daemon, and must cover both requirements', async () => {
  const [spec] = set(conversation).cases;
  const correct = await execute(spec);
  assert(correct.pass);
  assert.equal(correct.turns[0].after.decisions.filter((e) => e.outcome === 'delivered').length, 2);
  const wrong = await execute(spec, async ({ history }) => {
    assert(!/private-|FUTURE|originalError/.test(JSON.stringify(history)));
    assert(history[0].content.includes(spec.turns[0].messages[1].text));
    const call = structuredClone(correct.turns[0].attempts[0].call);
    call.input.covers = [correct.refs.A.eventId];
    return { call };
  });
  assert.equal(wrong.visible, true);
  assert.equal(wrong.pass, false);
  assert(wrong.errors.includes('covers'));
});
