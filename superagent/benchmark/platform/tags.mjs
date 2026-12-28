// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// The dataset owns the vocabulary. Each case contributes at most once per
// value, regardless of how many times the case will be executed.
export function normalizeTags(tags) {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) throw new Error('Expected tags to be an object');
  return Object.fromEntries(Object.entries(tags).map(([name, raw]) => {
    const values = Array.isArray(raw) ? raw : [raw];
    if (!name || name !== name.trim() || /[=\r\n]/.test(name) || !values.length ||
        values.some(v => typeof v !== 'string' || !v.trim() || /[\r\n]/.test(v))) {
      throw new Error('Expected a tag name without "=" and one or more non-empty text values');
    }
    return [name, [...new Set(values.map(v => v.trim()))]];
  }));
}

// Both --tag and the report URL use repeated name=value selectors. Match
// any selected value within a dimension, and all selected dimensions.
export function tagSelection(selectors = []) {
  const selected = new Map();
  for (const selector of selectors) {
    const i = selector.indexOf('=');
    if (i < 1 || !selector.slice(i + 1).trim() || /[\r\n]/.test(selector)) throw new Error('Use --tag name=value');
    const name = selector.slice(0, i);
    if (!selected.has(name)) selected.set(name, new Set());
    selected.get(name).add(selector.slice(i + 1));
  }
  return selected;
}

export function matchesTags(tags, selected, all = false, except) {
  for (const [name, values] of selected) {
    if (name === except) continue;
    if (!Object.hasOwn(tags ?? {}, name)) return false;
    if (all ? [...values].some(v => !tags[name].includes(v)) : !tags[name].some(v => values.has(v))) return false;
  }
  return true;
}

// Compare the same IDs on both sides even if labels changed. As with the
// title and group, use A's metadata and add B-only cases at the end.
export function caseUnion(runs) {
  const byId = new Map();
  for (const run of runs) {
    for (const c of run.cases) if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()];
}

export function restrictRuns(runs, ids) {
  if (!ids) return runs;
  return runs.map(run => ({ ...run, cases: run.cases.filter(c => ids.has(c.id)) }));
}

export function filterRuns(runs, options) {
  if (!options.tag?.length) return runs;
  const selected = tagSelection(options.tag);
  const ids = new Set(caseUnion(runs).filter(c => matchesTags(c.tags, selected, options['all-tags'])).map(c => c.id));
  if (!ids.size) throw new Error('No cases match the selected tags');
  return restrictRuns(runs, ids);
}

// A value's count shows the choices still available under the other filters.
export function tagCounts(cases, selected = new Map(), all = false) {
  const groups = new Map();
  for (const item of cases) {
    for (const [name, values] of Object.entries(item.tags ?? {})) {
      if (!groups.has(name)) groups.set(name, new Map());
      const counts = groups.get(name);
      const count = Number(matchesTags(item.tags, selected, all, all ? undefined : name));
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + count);
    }
  }
  return groups;
}
