// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { caseKey, dataset, digest, slug } from './dataset.mjs';
import { builtins } from './dataset-files.mjs';
import { casePairs, overall, totals } from './metrics.mjs';
import { stepsOf, summarizeCosts, trialCosts } from './usage.mjs';

export const defaultHome = () => path.resolve(process.env.OVSA_BENCH_HOME || path.join(os.homedir(), '.ovsa-bench'));
export const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const now = () => new Date().toISOString();
export const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

export function write(file, data) {
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data) + '\n', { mode: 0o600 });
  fs.renameSync(temp, file);
}

export function validId(name) {
  if (!slug(name)) throw new Error('Invalid ID');
  return name;
}

function folders(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && slug(d.name)).map((d) => d.name);
}

export function install(home, raw) {
  const set = dataset(raw);
  if (builtins.has(set.id)) throw new Error('Reserved built-in set. Choose a different ID with --id.');
  const dir = path.join(home, 'sets', set.id);
  mkdir(dir);
  write(path.join(dir, 'set.json'), set);
  return catalogEntry(set);
}

export function getSet(home, id) {
  if (builtins.has(id)) return builtins.get(id);
  const file = path.join(home, 'sets', validId(id), 'set.json');
  try {
    return dataset(read(file));
  } catch (error) {
    if (error.code === 'ENOENT') error.message = '评测集 ' + id + ' 已删除或不存在。';
    throw error;
  }
}

export function describe(set) {
  return { id: set.id, title: set.title, key: digest(set.cases.map(caseKey)), count: set.cases.length,
    pairs: casePairs(set.cases).length,
    histories: set.cases.filter((c) => c.source.type === 'history').length,
    decisions: set.cases.filter((c) => c.kind === 'decision').length };
}

// The comparison key deliberately ignores titles, splits and other metadata.
// A delete confirmation must identify the entire current version.
function catalogEntry(set) {
  return { ...describe(set), builtin: builtins.has(set.id), revision: digest(set) };
}

export function listSets(home) {
  const entries = Array.from(builtins.values(), catalogEntry);
  for (const id of folders(path.join(home, 'sets'))) {
    if (builtins.has(id)) continue;
    try {
      entries.push(catalogEntry(getSet(home, id)));
    } catch (error) {
      // A removed set may leave a directory containing the user's other files.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return entries;
}

export class DeletionError extends Error {}

// Running experiments already have their own set.json. Only remove installed
// copies and never recurse into directories next to them.
export function deleteSets(home, targets) {
  if (!Array.isArray(targets) || !targets.length) throw new DeletionError('请先选择评测集。');
  const ids = new Set();
  const root = path.join(home, 'sets');
  const plans = targets.map(target => {
    const { id, revision } = target ?? {};
    if (!slug(id) || ids.has(id)) throw new DeletionError('评测集编号无效或重复。');
    if (builtins.has(id)) throw new DeletionError('内置评测集不能删除。');
    ids.add(id);
    const dir = path.join(root, id);
    const file = path.join(dir, 'set.json');
    if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(dir).isDirectory() || !fs.lstatSync(file).isFile()) {
      throw new DeletionError(id + ' 不是本机安装的评测集。');
    }
    const set = getSet(home, id);
    if (set.id !== id || digest(set) !== revision) {
      throw new DeletionError('评测集 ' + id + ' 已更新，请重新核对后再删除。');
    }
    return { dir, file };
  });
  for (const { dir, file } of plans) {
    fs.unlinkSync(file);
    try { fs.rmdirSync(dir); } catch (error) {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    }
  }
  return { deleted: [...ids] };
}

const isRunId = id => typeof id === 'string' && /^R\d{3,}$/.test(id);

export function runDir(home, id) {
  if (!isRunId(id)) throw new Error('Invalid run ID');
  return path.join(home, 'runs', id);
}

export function reserve(home) {
  const root = path.join(home, 'runs');
  mkdir(root);
  // Evidence links and baseline references must never point at a different run.
  const highest = (max, id) => isRunId(id) ? Math.max(max, Number(id.slice(1))) : max;
  let n = folders(root).reduce(highest, 0);
  const retired = path.join(root, '.retired');
  if (fs.existsSync(retired)) n = fs.readFileSync(retired, 'utf8').split('\n').reduce(highest, n);
  for (;;) {
    const id = 'R' + String(++n).padStart(3, '0');
    const dir = runDir(home, id);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      return { id, dir };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

export function initialize(slot, set, config) {
  const { id, dir } = slot;
  write(path.join(dir, 'set.json'), set);
  const cases = set.cases.map((c) => ({
    id: c.id, title: c.title, split: c.split, group: c.group, kind: c.kind, source: c.source.type,
    // An explicit empty object also freezes the absence of tags.
    tags: c.tags ?? {},
    ...(typeof c.source.family === 'string' && { family: c.source.family }),
    ...(c.pair_id && { pair_id: c.pair_id }),
    ...(c.source.critical === true && { critical: true }),
    key: caseKey(c), grader: c.grader, trials: [],
  }));
  const run = { id, createdAt: now(), mode: 'model', repeat: 1, state: 'queued', pid: process.pid,
    scoring: 'ovsa-6', ...config, set: describe(set), cases };
  save(dir, run);
  return run;
}

export function save(dir, run) {
  run.updatedAt = now();
  run.totals = totals(run.cases, run.repeat);
  write(path.join(dir, 'run.json'), run);
}

export function finish(dir, run, state, error) {
  run.state = state;
  run.finishedAt = now();
  if (run.startedAt) run.elapsedMs = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  if (error) run.error = error;
  delete run.current;
  delete run.pid;
  save(dir, run);
}

export function record(dir, run, index, trial, detail, costs) {
  const c = run.cases[index];
  if (trial !== c.trials.length + 1) throw new Error('Trial out of sequence');
  const { pass, visible, execution, first, stale, errors, outcome, error } = detail;
  write(path.join(dir, c.id + '.' + trial + '.json'), detail);
  c.trials.push({ trial, status: error ? 'error' : 'ok', pass, visible, execution, first, stale, errors, outcome, error, ...costs });
  save(dir, run);
}

export function getRun(home, id) {
  const run = read(path.join(runDir(home, id), 'run.json'));
  run.totals.overall ??= overall(run.totals);
  // Only old reports with an already recorded pair score used families.
  // Recover those links from the full frozen run BEFORE filtering a review.
  if (run.set.pairs === undefined && run.totals.contrasts?.n) {
    const pairs = casePairs(run.cases, c => c.source === 'synthetic' && c.family);
    for (const pair of pairs) for (const item of pair) item.pair_id = item.family;
    run.set.pairs = pairs.length;
  }
  if (run.startedAt && run.finishedAt) run.elapsedMs ??= Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  if (run.pid && ['queued', 'running'].includes(run.state)) {
    try { process.kill(run.pid, 0); } catch (e) {
      if (e.code === 'ESRCH') {
        run.state = 'interrupted';
        run.error = 'Run process stopped before completing the set.';
      }
    }
  }
  return run;
}

// A run with its own annotations always keeps them. For an untagged run we
// can display today's tags on identical cases without rewriting the snapshot.
function supplementTags(home, run) {
  if (run.cases.some(c => c.tags)) return;
  let set;
  try { set = getSet(home, run.set.id); }
  catch { return; } // A deleted or unreadable dataset must not hide a saved run.
  const tagged = new Map(set.cases.filter(c => c.tags).map(c => [c.id, c]));
  for (const item of run.cases) {
    const c = tagged.get(item.id);
    if (c && caseKey(c) === item.key) {
      item.tags = c.tags;
      item.tagsFromSet = true;
    }
  }
}

// Hydrate only the detailed view. Never rewrite grades or files.
export function runWithCosts(home, id) {
  const run = getRun(home, id);
  supplementTags(home, run);
  if (run.mode !== 'model' || run.totals.tokenCalls !== undefined) return run;
  for (const item of run.cases) {
    for (const trial of item.trials) {
      if (!trial.calls) continue;
      const file = path.join(runDir(home, id), validId(item.id) + '.' + Number(trial.trial) + '.json');
      const recorded = fs.existsSync(file) ? trialCosts(read(file)) : null;
      if (recorded?.calls === trial.calls) {
        delete trial.turnCosts;
        Object.assign(trial, recorded);
      } else {
        // Old writers substituted zero for missing readings. Without
        // matching evidence they can establish call counts only.
        trial.tokens = null;
        for (const step of trial.turnCosts ?? []) if (step) step.tokens = null;
      }
    }
  }
  Object.assign(run.totals, summarizeCosts(run.cases.flatMap(item => item.trials.flatMap(stepsOf))));
  return run;
}

function evidenceFiles(dir, run) {
  const cases = new Set(run.cases.map(c => c.id));
  const files = fs.readdirSync(dir, { withFileTypes: true });
  for (const file of files) {
    // An interrupted write can leave its process-specific temp file behind.
    const name = file.name.replace(/\.\d+\.tmp$/, '');
    const trial = /^([\w-]+)\.([1-9]\d*)\.json$/.exec(name);
    const owned = name === 'run.json' || name === 'set.json' || /^[a-f0-9]{64}\.context\.json$/.test(name) ||
      (trial && cases.has(trial[1]) && Number(trial[2]) <= run.repeat);
    if (!file.isFile() || !owned) throw new DeletionError(run.id + ' 目录中有额外文件，请先移出再删除。');
  }
  return files;
}

// Validate the whole selection before removing any evidence. A run owns flat
// JSON files only. Never recursively delete a user's nested review export.
export function deleteRuns(home, targets) {
  if (!Array.isArray(targets) || !targets.length) throw new DeletionError('请先选择实验记录。');
  const ids = new Set();
  const plans = targets.map(target => {
    const { id, createdAt } = target ?? {};
    if (!isRunId(id) || ids.has(id)) throw new DeletionError('实验编号无效或重复。');
    ids.add(id);
    const dir = runDir(home, id);
    if (!fs.lstatSync(dir).isDirectory()) throw new DeletionError(id + ' 不是实验目录。');
    const run = getRun(home, id);
    if (run.id !== id || !createdAt || run.createdAt !== createdAt) throw new DeletionError(id + ' 记录已变化，请刷新后重试。');
    if (!['completed', 'partial', 'failed', 'interrupted'].includes(run.state)) {
      throw new DeletionError(id + ' 尚未结束，不能删除。');
    }
    return { dir, files: evidenceFiles(dir, run) };
  });
  fs.appendFileSync(path.join(home, 'runs', '.retired'), [...ids].join('\n') + '\n', { mode: 0o600 });
  for (const { dir, files } of plans) {
    for (const { name } of files) if (name !== 'run.json') fs.unlinkSync(path.join(dir, name));
    fs.unlinkSync(path.join(dir, 'run.json'));
    fs.rmdirSync(dir);
  }
  return { deleted: [...ids] };
}

export function overview(run) {
  const { pid, cases, ...summary } = run;
  return summary;
}

export function listRuns(home) {
  return folders(path.join(home, 'runs')).filter((id) => isRunId(id) && fs.existsSync(path.join(runDir(home, id), 'run.json')))
    .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1))).map((id) => overview(getRun(home, id)));
}

export function detail(home, id, caseId, trial) {
  const dir = runDir(home, id);
  const run = getRun(home, id);
  const item = run.cases.find((c) => c.id === validId(caseId));
  if (!item || !Number.isInteger(trial) || trial < 1 || trial > run.repeat) throw new Error('Invalid case or trial');
  const spec = read(path.join(dir, 'set.json')).cases.find((c) => c.id === caseId);
  const result = item.trials[trial - 1] ? read(path.join(dir, caseId + '.' + trial + '.json')) : null;
  return { spec, result };
}
