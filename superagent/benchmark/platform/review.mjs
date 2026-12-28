// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from './dataset.mjs';
import { compare, resultFor, totals } from './metrics.mjs';
import { filterRuns } from './tags.mjs';
import { runWithCosts, mkdir, read, runDir, validId, write } from './storage.mjs';

// Use the frozen set, never the currently installed one. Keep the index small
// enough to plan a review without loading every prompt into the reviewer.
function select(home, id, selected) {
  const run = runWithCosts(home, id);
  if (['queued', 'running'].includes(run.state)) throw new Error('Wait for ' + id + ' to finish before exporting');
  const dir = runDir(home, id);
  const cases = run.cases.filter(c => !selected || selected.has(c.id));
  const specs = new Map(read(path.join(dir, 'set.json')).cases.map(c => [c.id, c]));
  return { ...run, cases, specs, dir, byId: new Map(cases.map(item => [item.id, item])) };
}

function describe(run) {
  const { id, name, mode, state, repeat, model, settings, createdAt, finishedAt, set, target, prompt, scoring } = run;
  return { id, name, mode, state, error: run.error, repeat, model, settings, createdAt, finishedAt, dataset: set.id,
    target, prompt, scoring, totals: totals(run.cases, repeat) };
}

// Preserve absent records as gaps. A scripted check has no model request,
// and legacy imports cannot be reconstructed from today's policy or tools.
function evidence(run, item, trial, file, out, gaps) {
  const source = path.join(run.dir, item.id + '.' + trial + '.json');
  if (!fs.existsSync(source)) {
    gaps.push('missing-trial');
    return null;
  }
  const result = read(source);
  if (run.mode !== 'check' && !result.requests?.length) gaps.push('no-request-record');
  for (const request of result.requests ?? []) {
    const hash = request.context;
    const context = /^[a-f0-9]{64}$/.test(hash) && path.join(run.dir, hash + '.context.json');
    request.contextFile = null;
    if (!context || !fs.existsSync(context)) {
      gaps.push('missing-context');
      continue;
    }
    const name = 'contexts/' + hash + '.json';
    const dest = path.join(out, name);
    if (!fs.existsSync(dest)) {
      const data = read(context);
      if (digest(data) !== hash) throw new Error('Context checksum mismatch for ' + run.id + '/' + item.id);
      write(dest, data);
    }
    request.contextFile = name;
  }
  write(path.join(out, file), result);
  return file;
}

function exportCase(run, item, number, out, base) {
  const id = validId(item.id);
  const spec = run.specs.get(id);
  if (!spec) throw new Error('Missing frozen specification: ' + id);
  const trials = item.trials.map(summary => {
    const gaps = [];
    const name = `trials/${number}-${run.id}-${summary.trial}.json`;
    const file = evidence(run, item, summary.trial, name, out, gaps);
    return { ...summary, file, gaps, link: `${base}/#/runs/${run.id}/${id}?l=${summary.trial}` };
  });
  return { runId: run.id, key: item.key, spec, trials, notRun: run.repeat - trials.length };
}

export function exportReview(home, ids, options, base) {
  if (!ids.length || ids.length > 2 || ids[0] === ids[1]) throw new Error('Specify one run or two different runs');
  const selected = options.case === undefined ? null : new Set(options.case.split(','));
  const pool = ids.map(id => select(home, id, selected));
  if (selected && new Set(pool.flatMap(run => [...run.byId.keys()])).size !== selected.size) {
    throw new Error('Unknown case in the selected runs');
  }
  const runs = filterRuns(pool, options);
  const caseIds = new Set(runs.flatMap(run => run.cases.map(c => c.id)));
  const comparison = runs.length === 2 ? compare(...runs) : undefined;
  const { rows, ...paired } = comparison ?? {};
  const changes = new Map(rows?.map(row => [row.id, row.change]));
  const out = options.out === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-review-')) : path.resolve(options.out);
  if (options.out !== undefined) fs.mkdirSync(out, { mode: 0o700 });
  for (const dir of ['cases', 'trials', 'contexts']) mkdir(path.join(out, dir));
  const cases = [];
  for (const id of caseIds) {
    const number = String(cases.length + 1).padStart(3, '0');
    const file = 'cases/' + number + '.json';
    const observations = [], results = [];
    for (const run of runs) {
      const item = run.byId.get(id);
      if (!item) continue;
      const observation = exportCase(run, item, number, out, base);
      observations.push(observation);
      results.push({ runId: run.id, pair_id: item.pair_id, ...resultFor(item, run.repeat),
        tags: item.tags, tagsFromSet: item.tagsFromSet,
        gaps: observation.trials.filter(t => t.gaps.length).length });
    }
    write(path.join(out, file), { id, runs: observations });
    cases.push({ id, title: observations[0].spec.title, file, change: changes.get(id), results });
  }
  const guide = 'review.html';
  for (const asset of ['./web/' + guide, './web/mark.svg', '../../packages/console/console/brand/superagent.svg']) {
    fs.copyFileSync(new URL(asset, import.meta.url), path.join(out, path.basename(asset)));
  }
  const index = path.join(out, 'index.json');
  write(index, { schema: 'ovsa-bench.review.v1', guide, runs: runs.map(describe), paired: comparison && paired, cases });
  return { index, guide: path.join(out, guide), cases: cases.length, runs: ids, paired: comparison?.paired };
}
