// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { stepsOf, summarizeCosts } from './usage.mjs';

// Shared by the CLI and the read-only report. null means no observation.
export function ratio(rows, key) {
  const values = rows.map((r) => r[key]).filter((v) => typeof v === 'boolean');
  return { yes: values.filter(Boolean).length, n: values.length };
}

export function sum(rows, key) {
  return rows.reduce((total, row) => total + (row[key] ?? 0), 0);
}

// Every graded attempt has the same weight. Optional scores such as
// visibility or paired contrasts never add points to the overall score.
export function overall({ complete, decisions }) {
  const recorded = [complete, decisions].filter(Boolean);
  return { yes: sum(recorded, 'yes'), n: sum(recorded, 'n') };
}

export function resultFor(item, repeat) {
  const valid = item.trials.filter((t) => t.status === 'ok');
  const passed = ratio(valid, 'pass');
  const state = passed.n < repeat ? 'incomplete' : !passed.yes ? 'failed'
    : passed.yes === passed.n ? 'passed' : 'variable';
  return { ...passed, state, visible: ratio(valid, 'visible'), first: ratio(valid, 'first'),
    errors: item.trials.length - valid.length, ...summarizeCosts(item.trials.flatMap(stepsOf)) };
}

export function casePairs(cases, key = c => c.pair_id) {
  const groups = Map.groupBy(cases.filter(c => key(c)), key);
  return [...groups.values()].filter(group => group.length === 2);
}

// The two cases must both be graded in the same repetition. Across
// experiments match by the two actual case IDs, even if a pair was renamed.
function contrastScores(cases) {
  const scores = new Map();
  for (const [first, second] of casePairs(cases)) {
    const ids = [first.id, second.id].sort();
    const right = new Map(second.trials.map((t, i) => [t.trial ?? i + 1, t]));
    for (const [index, a] of first.trials.entries()) {
      const trial = a.trial ?? index + 1;
      const b = right.get(trial);
      if (a.status !== 'ok' || b?.status !== 'ok' || typeof a.pass !== 'boolean' || typeof b.pass !== 'boolean') continue;
      scores.set(JSON.stringify([...ids, trial]), a.pass && b.pass);
    }
  }
  return scores;
}

function contrastResults(cases, peers) {
  const other = peers && contrastScores(peers);
  let yes = 0, n = 0;
  for (const [key, pass] of contrastScores(cases)) {
    if (other && !other.has(key)) continue;
    n++;
    if (pass) yes++;
  }
  return { yes, n };
}

export function totals(cases, repeat, peers) {
  const trials = cases.flatMap((item) => item.trials);
  const scored = trials.filter((t) => t.status === 'ok');
  const ofKind = (kind) => cases.filter((c) => c.kind === kind).flatMap((c) => c.trials.filter((t) => t.status === 'ok'));
  const conversations = ofKind('conversation');
  const decisions = ofKind('decision');
  const counts = { passed: 0, variable: 0, failed: 0, incomplete: 0 };
  for (const item of cases) counts[resultFor(item, repeat).state]++;
  const scores = { complete: ratio(conversations, 'pass'), decisions: ratio(decisions, 'pass') };
  return {
    planned: cases.length * repeat, finished: trials.length, errors: trials.length - scored.length,
    cases: cases.length, counts, ...scores, overall: overall(scores), execution: ratio(conversations, 'execution'),
    visible: ratio(conversations, 'visible'),
    contrasts: contrastResults(cases, peers),
    critical: ratio(cases.filter(c => c.critical).flatMap(c => c.trials.filter(t => t.status === 'ok')), 'pass'),
    first: ratio(conversations, 'first'),
    unknownVisible: conversations.filter((t) => t.visible === null).length,
    recovered: decisions.filter((t) => t.outcome === 'resolved').length,
    repeated: decisions.filter((t) => t.outcome === 'repeated').length,
    otherError: decisions.filter((t) => t.outcome === 'other-error').length,
    ...summarizeCosts(trials.flatMap(stepsOf)), stale: sum(trials, 'stale'),
  };
}

// A shorter trace is not evidence of lower cost. Compare only requests
// made at the same turn of the same repetition. A decision has one step.
function project(item, peer) {
  const common = [];
  const other = new Map(peer.trials.map((trial, i) => [trial.trial ?? i + 1, trial]));
  const trials = item.trials.map((trial, index) => {
    const b = other.get(trial.trial ?? index + 1);
    if (item.kind === 'decision' && b) {
      common.push(...stepsOf(trial));
    } else if (trial.turnCosts && b?.turnCosts) {
      for (const [i, turn] of trial.turnCosts.entries()) {
        if (!turn || !b.turnCosts[i]) continue;
        common.push(turn);
      }
    }
    const both = key => typeof trial[key] === 'boolean' && typeof b?.[key] === 'boolean' ? trial[key] : null;
    return { ...trial, visible: both('visible'), first: both('first'), execution: both('execution') };
  });
  return { ...item, trials, common, critical: item.critical && peer.critical };
}

function pairedCosts(steps, raw) {
  const costs = summarizeCosts(steps);
  return { ...raw, rawCalls: raw.calls, rawTokens: raw.tokens, rawModelMs: raw.modelMs,
    ...costs, calls: steps.length ? costs.calls : null };
}

function pairedTotals(items, repeat, peers) {
  const raw = totals(items, repeat, peers);
  const byKind = kind => items.filter(item => item.kind === kind).flatMap(item => item.common);
  const turns = byKind('conversation'), decisions = byKind('decision');
  const result = pairedCosts([...turns, ...decisions], raw);
  return { ...result, common: { turns: turns.length, conversationCalls: sum(turns, 'calls'),
    decisions: decisions.length, decisionCalls: sum(decisions, 'calls'), tokens: result.tokens } };
}

function pairedResult(item, repeat) {
  return pairedCosts(item.common, resultFor(item, repeat));
}

export function compare(left, right) {
  if ((left.mode === 'check') !== (right.mode === 'check')) throw new Error('Cannot compare a fixture check to model results');
  const a = new Map(left.cases.map((item) => [item.id, item]));
  const b = new Map(right.cases.map((item) => [item.id, item]));
  const leftItems = [], rightItems = [];
  const rows = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(id), after = b.get(id);
    const src = before ?? after;
    let x = before && resultFor(before, left.repeat);
    let y = after && resultFor(after, right.repeat);
    let change;
    if (!x || !y) change = 'missing';
    else if (before.key !== after.key || left.scoring !== right.scoring) change = 'changed';
    else if (x.state === 'incomplete' || y.state === 'incomplete') change = 'incomplete';
    else {
      const l = project(before, after);
      const r = project(after, before);
      leftItems.push(l);
      rightItems.push(r);
      x = pairedResult(l, left.repeat);
      y = pairedResult(r, right.repeat);
      const delta = y.yes * x.n - x.yes * y.n;
      change = delta > 0 ? 'improved' : delta < 0 ? 'regressed' : y.yes === y.n ? 'passed' : y.yes ? 'variable' : 'failed';
    }
    rows.push({ id, title: src.title, kind: src.kind, group: src.group, ...(src.tags && { tags: src.tags }),
      change, left: x, right: y });
  }
  return {
    rows, paired: leftItems.length,
    left: pairedTotals(leftItems, left.repeat, rightItems), right: pairedTotals(rightItems, right.repeat, leftItems),
    changes: Object.fromEntries(['improved', 'regressed', 'passed', 'failed', 'variable', 'missing', 'changed', 'incomplete']
      .map((label) => [label, rows.filter((r) => r.change === label).length])),
  };
}
