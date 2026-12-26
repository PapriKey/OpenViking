// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// One model request, including a rejected proposal or an HTTP failure.
// Only use provider readings. Cached tokens are already part of input.
const reading = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

export function requestCost({ response, ms }) {
  const usage = response?.usage;
  const inputTokens = reading(usage?.input_tokens);
  const cached = reading(usage?.input_tokens_details?.cached_tokens);
  return {
    tokens: reading(usage?.total_tokens), inputTokens, outputTokens: reading(usage?.output_tokens),
    cachedTokens: cached !== null && inputTokens !== null && cached <= inputTokens ? cached : null,
    ms: reading(response?.ms ?? ms),
  };
}

function step(samples) {
  const tokens = samples.every(s => s.tokens !== null) ? samples.reduce((n, s) => n + s.tokens, 0) : null;
  return { calls: samples.length, tokens, samples };
}

// Keep step positions, including scripted background. Requests and turn
// attempts describe the same calls. Never add their usage together.
export function trialCosts(detail) {
  const requests = detail.requests?.map(requestCost);
  const turns = detail.turns;
  let offset = 0;
  const turnCosts = turns?.map(turn => {
    if (turn.fixed) return null;
    const start = offset;
    offset += turn.attempts.length;
    return step(requests ? requests.slice(start, offset) : turn.attempts.map(response => requestCost({ response })));
  });
  // Errors can stop execution before the daemon returns a trace. Keep
  // these costs in the run, without assigning them to a conversation step.
  if (turns && (!requests || offset === requests.length)) {
    const { calls, tokens } = summarizeCosts(turnCosts);
    return { calls, tokens, turnCosts };
  }
  const samples = requests ?? (detail.attempt ? [requestCost({ response: detail.attempt })] : []);
  if (!samples.length) return { calls: 0, tokens: null };
  const cost = step(samples);
  return { calls: cost.calls, tokens: cost.tokens, ...(detail.attempt ? { turnCosts: [cost] } : { samples }) };
}

export function stepsOf(trial) {
  return trial.turnCosts ?? [trial];
}

// Compute percentiles from the actual requests, never from averages or
// percentiles of subgroups. A partial total is not a comparable total.
export function summarizeCosts(steps) {
  const records = steps.filter(s => s?.calls > 0);
  const calls = records.reduce((n, s) => n + s.calls, 0);
  // Legacy trial.ms includes the daemon and fixtures, not one request.
  const samples = records.flatMap(s => s.samples ?? [{ calls: s.calls, tokens: s.tokens }]);
  const known = samples.filter(s => reading(s.tokens) !== null);
  const tokenCalls = known.reduce((n, s) => n + (s.calls ?? 1), 0);
  const knownTokens = known.reduce((n, s) => n + s.tokens, 0);
  const total = field => calls && samples.length === calls && samples.every(s => reading(s[field]) !== null)
    ? samples.reduce((n, s) => n + s[field], 0) : null;
  const inputTokens = total('inputTokens'), cachedTokens = total('cachedTokens');
  const times = samples.map(s => s.ms).filter(n => reading(n) !== null).sort((a, b) => a - b);
  const percentile = q => calls && times.length === calls ? times[Math.ceil(calls * q) - 1] : null;
  return {
    calls, tokens: calls && tokenCalls === calls ? knownTokens : null, tokenCalls, knownTokens: tokenCalls ? knownTokens : null,
    inputTokens, cachedTokens, outputTokens: total('outputTokens'),
    uncachedTokens: inputTokens === null || cachedTokens === null ? null : inputTokens - cachedTokens,
    cacheHitRate: inputTokens && cachedTokens !== null ? cachedTokens / inputTokens : null,
    timedCalls: times.length, modelMs: total('ms'), p50Ms: percentile(0.5), p95Ms: percentile(0.95),
  };
}
