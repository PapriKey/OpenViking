// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import test from 'node:test';
import assert from 'node:assert/strict';
import { builtins } from '../platform/dataset-files.mjs';
import { caseKey } from '../platform/dataset.mjs';
import { casePairs } from '../platform/metrics.mjs';
import { nextAction } from '../platform/decision.mjs';
import { openWorld, validateRouterCall } from '../message-decision-e2e/router/world.mjs';
import { profileFor } from '../message-decision-e2e/router/tools.mjs';

test('the local Router suites keep their coverage and independent splits', () => {
  const { cases } = builtins.get('router-56');
  assert.equal(cases.length, 56);
  const assigned = cases.filter(c => c.turns.some(t => t.expect.task));
  assert.equal(assigned.length, 50);
  assert.equal(assigned.filter(c => c.turns.some(t => t.expect.task && !t.fixed)).length, 6);
  assert.equal(new Set(cases.map(caseKey)).size, 56);
  assert.equal(cases.filter(c => c.split === 'dev').length, 18);
  assert.equal(cases.filter(c => c.split === 'test').length, 22);
  assert.equal(cases.filter(c => c.turns.some(t => t.during)).length, 4);
  for (const c of cases) assert(cases.some(other => other.split !== c.split && other.group === c.group));
  const tasks = builtins.get('router-tasks');
  assert.equal(tasks.cases.length, 6);
  assert(tasks.cases.every(c => c.turns.every(t => !t.fixed)));
});

const suite = builtins.get('router-regression');
const decisions = suite.cases.filter(c => c.kind === 'decision');
const byId = id => suite.cases.find(c => c.id === id);

test('only declared pairs count, including after selecting a subset of the regression suite', () => {
  assert.equal(casePairs(suite.cases).length, 24);
  const campus = suite.cases.filter(c => c.source.family === 'campus');
  assert.equal(campus.length, 4);
  assert.deepEqual(casePairs(campus.slice(0, 2)), []);
  for (const id of ['router-56', 'router-tasks']) assert.deepEqual(casePairs(builtins.get(id).cases), []);
});

test('paired decisions share a tool menu but reject the opposite choice and prior mistakes', () => {
  for (const c of decisions) {
    const peers = decisions.filter(d => d.source.family === c.source.family && d !== c);
    assert(peers.length, c.id);
    for (const peer of peers) {
      assert.deepEqual(c.input.extraTools, peer.input.extraTools);
      assert.equal(nextAction(c.expect, peer.reference).pass, false, c.id);
    }
    if (c.expect.originalError) {
      const prior = c.input.history.findLast(row => row.type === 'function_call');
      const call = { tool: prior.name, input: JSON.parse(prior.arguments) };
      assert.equal(nextAction(c.expect, call).outcome, 'repeated', c.id);
    }
  }
  const bundle = byId('bundle-requirement');
  const reversed = structuredClone(bundle.reference);
  reversed.input.trigger_ids.reverse();
  assert(!nextAction(bundle.expect, reversed).pass);
  const retry = byId('withdraw-replace');
  const alternate = structuredClone(retry.reference);
  Object.assign(alternate.input, { interim: false, reply_in_thread: false });
  assert(nextAction(retry.expect, alternate).pass);
  alternate.input.interim = true;
  assert(!nextAction(retry.expect, alternate).pass);
});

test('published tools accept all local references and prior calls', async t => {
  const extra = [...new Set(decisions.flatMap(c => c.input.extraTools ?? []))];
  const world = await openWorld({}, extra);
  t.after(() => world.close());
  const profile = await world.profile();
  for (const c of decisions) {
    const { tools } = profileFor(profile, c.input);
    validateRouterCall(tools, c.reference);
    for (const row of c.input.history.filter(r => r.type === 'function_call')) {
      validateRouterCall(tools, { tool: row.name, input: JSON.parse(row.arguments) });
    }
  }
});
