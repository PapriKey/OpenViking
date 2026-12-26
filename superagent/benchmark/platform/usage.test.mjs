// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, totals } from './metrics.mjs';
import { requestCost, stepsOf, summarizeCosts, trialCosts } from './usage.mjs';

function request(ms, input, cached, output = 5) {
  return { response: { ms, usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached },
    output_tokens: output, total_tokens: input + output } } };
}

function conversation(trial, ...groups) {
  const turns = groups.map(group => group
    ? { attempts: group.map(r => r.response) }
    : { fixed: true, attempts: [{ call: { tool: 'stay_silent' } }] });
  const requests = groups.filter(Boolean).flat();
  return { trial, pass: true, status: 'ok', ms: 10000, ...trialCosts({ turns, requests }) };
}

test('count requests once, weight cache by input volume, and keep fixed turns out of model measurements', () => {
  const t = conversation(1, null, [request(200, 100, 80), request(100, 300, 0)], [request(400, 600, 500)]);
  assert.equal(t.turnCosts[0], null);
  assert.equal(t.turnCosts[1].calls, 2);
  const actual = summarizeCosts(stepsOf(t));
  assert.deepEqual(actual, { calls: 3, tokens: 1015, knownTokens: 1015, tokenCalls: 3, inputTokens: 1000,
    outputTokens: 15, cachedTokens: 580, cacheHitRate: 0.58, uncachedTokens: 420,
    modelMs: 700, timedCalls: 3, p50Ms: 200, p95Ms: 400 });
  const old = { turns: [{ attempts: [request(50, 10, 5).response] }] };
  assert.equal(summarizeCosts(stepsOf(trialCosts(old))).modelMs, 50);
  assert.equal(summarizeCosts([{ calls: 1, tokens: 40, ms: 9500 }]).modelMs, null);
});

test('use the nearest rank of all request durations across repeated trials, including retries', () => {
  const many = Array.from({ length: 19 }, (_, i) => request(19 - i, 50, 0));
  const trials = [conversation(1, many.slice(0, 8), many.slice(8, 16), many.slice(16)), conversation(2, [request(5000, 50, 0)])];
  const result = totals([{ kind: 'conversation', trials }], 2);
  assert.equal(result.p50Ms, 10);
  assert.equal(result.p95Ms, 19);
  assert.equal(result.modelMs, 5190);
  assert.equal(result.uncachedTokens, 1000);
  assert.equal(result.cacheHitRate, 0);
});

test('missing usage differs from zero, and errors keep measured time without manufacturing tokens', () => {
  const partial = trialCosts({ requests: [request(10, 200, 0), { ms: 70 }] });
  assert.equal(partial.turnCosts, undefined);
  const cost = summarizeCosts(stepsOf(partial));
  assert.equal(cost.calls, 2);
  assert.equal(cost.tokens, null);
  assert.equal(cost.knownTokens, 205);
  assert.equal(cost.tokenCalls, 1);
  assert.equal(cost.modelMs, 80);
  assert.equal(cost.inputTokens, null);
  const zero = requestCost(request(0, 0, 0, 0));
  assert.equal(zero.tokens, 0);
  assert.equal(zero.ms, 0);
  assert.equal(requestCost(request(1, 2, 3)).cachedTokens, null);
  const noCache = summarizeCosts(stepsOf(conversation(1, [request(10, 100, undefined), request(undefined, 10, 0)])));
  assert.equal(noCache.inputTokens, 110);
  assert.equal(noCache.cachedTokens, null);
  assert.equal(noCache.uncachedTokens, null);
  assert.equal(noCache.cacheHitRate, null);
  assert.equal(noCache.modelMs, null);
  assert.equal(noCache.p95Ms, null);
  assert.equal(noCache.timedCalls, 1);
  assert.equal(summarizeCosts([]).tokens, null);
});

test('compare the same reached steps, including decisions, but retain actual raw costs for early stops', () => {
  const decision = { trial: 1, status: 'ok', pass: true, ...trialCosts({ attempt: request(40, 300, 200).response }) };
  const run = trial => ({ repeat: 1, cases: [
    { id: 'dialog', kind: 'conversation', trials: [trial] },
    { id: 'decision', kind: 'decision', trials: [decision] },
  ] });
  const pair = compare(run(conversation(1, null, [request(25, 100, 80)], [request(1000, 1000, 0)])),
    run(conversation(1, null, [request(10, 80, 60), request(35, 20, 10)])));
  assert.equal(pair.left.rawModelMs, 1065);
  assert.equal(pair.left.rawTokens, 1415);
  assert.deepEqual([pair.left.modelMs, pair.right.modelMs], [65, 85]);
  assert.deepEqual([pair.left.p95Ms, pair.right.p95Ms], [40, 40]);
  assert.deepEqual([pair.left.tokens, pair.right.tokens], [410, 415]);
  assert.deepEqual([pair.left.uncachedTokens, pair.right.uncachedTokens], [120, 130]);
  assert.deepEqual([pair.rows[0].left.modelMs, pair.rows[0].right.modelMs], [25, 45]);
  assert.deepEqual([pair.rows[0].left.calls, pair.rows[0].right.calls], [1, 2]);
  assert.equal(pair.left.common.turns, 1);
  assert.equal(pair.left.common.decisions, 1);
});
