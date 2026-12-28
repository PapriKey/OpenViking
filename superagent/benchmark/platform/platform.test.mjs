// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { caseKey, dataset, digest } from './dataset.mjs';
import { builtins, casesJSONL, loadBuiltins } from './dataset-files.mjs';
import { quietStop } from '../message-decision-e2e/fixtures.mjs';
import { choose, nextAction } from './decision.mjs';
import { compare, totals } from './metrics.mjs';
import { createReportServer } from './server.mjs';
import { install, getRun, getSet, read, detail, listRuns, listSets, initialize, reserve, record, finish, runWithCosts } from './storage.mjs';
import { tagCounts, tagSelection } from './tags.mjs';
import { prepareRun, runExperiment, select } from './experiment.mjs';
import { root } from './target.mjs';
import { external } from '../message-decision-e2e/router/score.mjs';
import { arkActor, requestBody } from '../message-decision-e2e/router/actor.mjs';

const starter = read(new URL('./examples/author.json', import.meta.url));
const [conversation, decision] = dataset(starter).cases;
const single = (c) => ({ version: 1, id: 'example', title: 'Examples', cases: [c] });
const cli = fileURLToPath(new URL('../ovsa-bench.mjs', import.meta.url));
function temp(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-tests-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function invoke(home, ...args) {
  const r = spawnSync(process.execPath, [cli, ...args, '--json'], {
    encoding: 'utf8', env: { ...process.env, OVSA_BENCH_HOME: home, ARK_EP: '', ARK_API_KEY: '' },
  });
  return { status: r.status, data: JSON.parse((r.stdout || r.stderr).trim().split('\n').at(-1)) };
}
const outcome = (pass, visible = true, first = pass) => ({ status: 'ok', calls: 1, pass, visible, first });
const row = (id, trials, extra = {}) => ({ id, key: id, kind: 'conversation', trials, ...extra });
const run = (cases, repeat = 1) => ({ cases, repeat, mode: 'model', scoring: 'ovsa-2' });

test('case keys track behavior independently of display names', () => {
  assert.equal(caseKey(conversation), caseKey({ ...conversation, title: 'Display rename' }));
  const changed = structuredClone(conversation);
  changed.turns[0].expect.body = 'another answer';
  assert.notEqual(caseKey(changed), caseKey(conversation));
  assert.deepEqual(dataset(dataset(starter)), dataset(starter));
});

test('tag vocabulary belongs to authors and never changes behavior, pairing or model input', async t => {
  const home = temp(t);
  const tags = { 区域: '华北', 动作: ['新增', '查询', ' 查询 '], ['__proto__']: 'a=b' };
  const set = dataset(single({ ...decision, tags }));
  const [c] = set.cases;
  assert.deepEqual(c.tags, { 区域: ['华北'], 动作: ['新增', '查询'], ['__proto__']: ['a=b'] });
  assert.equal(caseKey(c), caseKey(decision));
  const old = install(home, set);
  assert.equal(select(home, set.id, { tag: ['__proto__=a=b'] }).cases.length, 1);
  const fresh = install(home, single(decision));
  assert.equal(fresh.key, old.key);
  assert.notEqual(fresh.revision, old.revision);
  for (const bad of [null, [], 'x', { x: '' }, { x: [] }, { x: [1] }, { x: [' '] }, { 'a=b': 'x' }]) {
    assert.throws(() => dataset(single({ ...decision, tags: bad })), /tag/);
  }
  const prompts = [];
  for (const item of [c, decision]) {
    const score = await choose(item, prompt => { prompts.push(prompt); return { call: item.reference }; });
    assert(score.pass);
  }
  assert.deepEqual(prompts[0], prompts[1]);
});

test('tag selection intersects dimensions, supports unions and exact intersections, and deduplicates cases', t => {
  const home = temp(t);
  const cases = [
    { ...conversation, id: 'one', tags: { 区域: '华北', 业务: ['工单', '物流', '物流'] } },
    { ...conversation, id: 'two', tags: { 区域: '华北', 业务: '物流' } },
    { ...conversation, id: 'three', tags: { 区域: '华东', 业务: '工单' } },
    { ...conversation, id: 'four', tags: undefined },
  ];
  const set = dataset({ ...starter, cases });
  install(home, set);
  const tag = ['区域=华北', '业务=工单', '业务=物流'];
  const pick = opts => select(home, set.id, opts).cases.map(c => c.id);
  assert.deepEqual(pick({ tag }), ['one', 'two']);
  assert.deepEqual(pick({ tag, 'all-tags': true }), ['one']);
  assert.deepEqual(pick({ tag, case: 'two,three' }), ['two']);
  assert.throws(() => pick({ tag, case: 'one,no-such-id' }), /Unknown case/);
  assert.throws(() => pick({ tag: ['区域=南'] }), /empty selection/);
  assert.throws(() => pick({ tag: ['区域'] }), /name=value/);
  const counts = tagCounts(set.cases, tagSelection(tag));
  assert.deepEqual([...counts.get('业务')], [['工单', 1], ['物流', 2]]);
  assert.deepEqual([...counts.get('区域')], [['华北', 2], ['华东', 1]]);
  assert.equal(tagCounts(set.cases, tagSelection(tag), true).get('业务').get('物流'), 1);
  const result = spawnSync(process.execPath, [cli, 'show', set.id, '--tag', '业务=物流', '--tag', '业务=工单',
    '--all-tags', '--jsonl'], { encoding: 'utf8', env: { ...process.env, OVSA_BENCH_HOME: home } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), set.cases[0]);
  assert.notEqual(invoke(home, 'list', '--tag', '区域=华北').status, 0);
  assert.notEqual(invoke(home, 'show', set.id, '--all-tags').status, 0);
});

test('compare and review select the same case IDs from the first run even after retagging', t => {
  const home = temp(t);
  function create(labels) {
    const cases = labels.map((value, i) => ({ ...conversation, id: 'item-' + i, tags: { tier: value }, pair_id: 'contrast' }));
    const slot = reserve(home);
    const set = dataset({ ...starter, cases });
    install(home, set);
    const result = initialize(slot, set, { mode: 'check' });
    for (const i of [0, 1]) record(slot.dir, result, i, 1, { pass: true });
    finish(slot.dir, result, 'completed');
    return result.id;
  }
  const a = create(['one & two', 'three']), b = create(['three', 'one & two']);
  const tag = 'tier=one & two';
  const pair = invoke(home, 'compare', a, b, '--tag', tag);
  assert.equal(pair.status, 0);
  assert.equal(pair.data.paired, 1);
  assert.equal(pair.data.rows[0].id, 'item-0');
  assert.deepEqual(pair.data.rows[0].tags.tier, ['one & two']);
  assert.equal(pair.data.left.contrasts.n, 0);
  assert.deepEqual(new URLSearchParams(pair.data.compare.split('?')[1]).getAll('tag'), [tag]);
  const pack = invoke(home, 'review', a, b, '--tag', tag, '--case', 'item-0,item-1', '--out', path.join(home, 'review'));
  assert.equal(pack.status, 0);
  const index = read(pack.data.index);
  assert.deepEqual(index.cases.map(c => c.id), ['item-0']);
  assert.deepEqual(index.cases[0].results.map(x => x.tags.tier[0]), ['one & two', 'three']);
  assert.equal(index.paired.paired, 1);
  assert.notEqual(invoke(home, 'review', a, '--tag', 'tier=missing').status, 0);
});

test('only legacy runs receive read-only tags on identical cases, never from a changed answer or deleted set', t => {
  const home = temp(t);
  const set = dataset({ ...starter, cases: [conversation, decision].map(({ tags, ...c }) => c) });
  const slot = reserve(home);
  const run = initialize(slot, set, { mode: 'check' });
  finish(slot.dir, run, 'completed');
  install(home, starter);
  assert.deepEqual(runWithCosts(home, run.id).cases.map(c => c.tags), [{}, {}]);
  for (const c of run.cases) delete c.tags;
  finish(slot.dir, run, 'completed');
  const edited = structuredClone(conversation);
  edited.turns[0].expect.body = 'different';
  install(home, { ...starter, cases: [edited, decision] });
  const [first, second] = runWithCosts(home, run.id).cases;
  assert.equal(first.tags, undefined);
  assert.deepEqual(second.tags, decision.tags);
  assert.equal(second.tagsFromSet, true);
  assert.equal(getRun(home, run.id).cases[1].tags, undefined);
  assert.equal(read(path.join(slot.dir, 'set.json')).cases[1].tags, undefined);
  fs.unlinkSync(path.join(home, 'sets', starter.id, 'set.json'));
  assert(!runWithCosts(home, run.id).cases.some(c => c.tags));
});

test('explicit pairing works for historical cases, survives JSONL and is independent of source and grading', t => {
  const home = temp(t);
  const one = { ...conversation, id: 'one', pair_id: 'intent',
    source: { type: 'history', family: 'original', reviewed: true, limits: ['anonymized'], seq: 18 } };
  const two = { ...one, id: 'two', source: { ...one.source, family: 'other', seq: 48 } };
  const set = dataset({ ...starter, cases: [one, two] });
  assert.deepEqual(casesJSONL(set).trim().split('\n').map(s => JSON.parse(s).pair_id), ['intent', 'intent']);
  assert.equal(caseKey(one), caseKey({ ...one, pair_id: 'new-name' }));
  assert.equal(install(home, set).pairs, 1);
  assert.equal(install(home, single(one)).pairs, 0);
  const slot = reserve(home);
  const exp = initialize(slot, set, {});
  for (const i of [0, 1]) record(slot.dir, exp, i, 1, { pass: true });
  finish(slot.dir, exp, 'completed');
  const readBack = getRun(home, exp.id);
  assert.deepEqual(readBack.cases.map(c => c.pair_id), ['intent', 'intent']);
  assert.deepEqual(readBack.totals.contrasts, { yes: 1, n: 1 });
  assert.equal(totals(readBack.cases.slice(0, 1), 1).contrasts.n, 0);
  const pack = invoke(home, 'review', exp.id, '--case', one.id, '--out', path.join(home, 'export'));
  assert.equal(pack.status, 0);
  const index = read(pack.data.index);
  assert.equal(index.cases[0].results[0].pair_id, 'intent');
  assert.deepEqual(index.runs[0].totals.overall, { yes: 1, n: 1 });
  assert.deepEqual(index.runs[0].totals.contrasts, { yes: 0, n: 0 });
  for (const bad of ['', null, 1, 'bad id']) assert.throws(() => dataset(single({ ...one, pair_id: bad })), /pair_id/);
  assert.throws(() => dataset({ ...starter, cases: [one, two, { ...one, id: 'third' }] }), /two cases/);
  assert.throws(() => dataset({ ...starter, cases: [one, { ...two, split: 'another' }] }), /pair_id/);
});

test('overall counts graded trials once across kinds, regardless of optional metrics or missing answers', () => {
  const cases = [
    row('a', [outcome(true), outcome(true)], { critical: true, pair_id: 'x' }),
    row('b', [outcome(true), outcome(false)], { pair_id: 'x' }),
    row('c', [outcome(false), { status: 'error' }], { kind: 'decision' }),
  ];
  const result = totals(cases, 2);
  assert.deepEqual(result.overall, { yes: 3, n: 5 });
  assert.deepEqual(result.contrasts, { yes: 1, n: 2 });
  assert.deepEqual(compare(run(cases, 2), run(cases, 2)).left.overall, { yes: 3, n: 4 });
});

test('comparison matches pair membership and trial, and only shares risk labels on both sides', () => {
  const pair = (id, pair_id, critical = false) => row(id, [outcome(true)], { pair_id, critical });
  const before = [pair('a', 'ab', true), pair('b', 'ab', true), pair('c', 'cd'), pair('d', 'cd')];
  const regrouped = [pair('a', 'ac'), pair('b', 'bd', true), pair('c', 'ac'), pair('d', 'bd')];
  const diff = compare(run(before), run(regrouped));
  assert.equal(diff.paired, 4);
  for (const side of [diff.left, diff.right]) {
    assert.deepEqual(side.contrasts, { yes: 0, n: 0 });
    assert.deepEqual(side.critical, { yes: 1, n: 1 });
  }
  const after = [pair('b', 'rename'), pair('a', 'rename')];
  after[0].trials[0].pass = false;
  for (const item of after) item.trials.push(outcome(true));
  const renamed = compare(run(before), run(after, 2));
  assert.deepEqual(renamed.left.contrasts, { yes: 1, n: 1 });
  assert.deepEqual(renamed.right.contrasts, { yes: 0, n: 1 });
  assert.deepEqual(totals(after, 2).contrasts, { yes: 1, n: 2 });
  after[1].trials = [{ ...outcome(true), trial: 3 }];
  assert.equal(totals(after, 3).contrasts.n, 0);
});

test('family alone is never a pair in new runs, and only a frozen legacy score restores a link', t => {
  const home = temp(t);
  const cases = ['one', 'two'].map(id => ({ ...conversation, id, source: { type: 'synthetic', family: 'topic' } }));
  const slot = reserve(home);
  const exp = initialize(slot, dataset({ ...starter, cases }), {});
  for (const i of [0, 1]) record(slot.dir, exp, i, 1, { pass: true });
  assert.equal(exp.totals.contrasts.n, 0);
  const file = path.join(slot.dir, 'run.json');
  delete exp.set.pairs;
  delete exp.totals.contrasts;
  delete exp.totals.overall;
  fs.writeFileSync(file, JSON.stringify(exp));
  assert.equal(getRun(home, exp.id).cases[0].pair_id, undefined);
  exp.totals.contrasts = { yes: 1, n: 1 };
  fs.writeFileSync(file, JSON.stringify(exp));
  const legacy = getRun(home, exp.id);
  assert.equal(legacy.set.pairs, 1);
  assert.deepEqual(legacy.totals.overall, { yes: 2, n: 2 });
  assert.deepEqual(totals(legacy.cases, 1).contrasts, exp.totals.contrasts);
  assert.deepEqual(read(file), JSON.parse(JSON.stringify(exp)));
});

test('directory datasets and JSONL exports round-trip through the CLI, one complete case per line', t => {
  const home = temp(t);
  const dir = path.join(home, 'datasets', 'copy');
  assert.equal(loadBuiltins(path.dirname(dir)).size, 0);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { version: 1, id: 'copy', title: 'Example' };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  const rows = casesJSONL(starter);
  const file = path.join(dir, 'cases.jsonl');
  fs.writeFileSync(file, '\uFEFF' + rows.trimEnd().replaceAll('\n', '\r\n'));
  const copy = { ...manifest, cases: [conversation, decision] };
  assert.deepEqual(loadBuiltins(path.dirname(dir)).get('copy'), copy);
  assert.equal(invoke(home, 'add', dir).status, 0);
  assert.deepEqual(getSet(home, 'copy'), copy);
  assert.equal(invoke(home, 'add', file, '--id', 'edited', '--title', 'Edited').status, 0);
  assert.deepEqual(getSet(home, 'edited'), { ...copy, id: 'edited', title: 'Edited' });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, id: 'other' }));
  assert.throws(() => loadBuiltins(path.dirname(dir)), /match the directory/);
  const subset = spawnSync(process.execPath, [cli, 'show', 'copy', '--case', conversation.id, '--jsonl'],
    { encoding: 'utf8', env: { ...process.env, OVSA_BENCH_HOME: home } });
  assert.equal(subset.status, 0, subset.stderr);
  const selected = [conversation];
  assert.deepEqual(subset.stdout.trimEnd().split('\n').map(line => JSON.parse(line)), selected);
  const subsetFile = path.join(home, 'subset.jsonl');
  fs.writeFileSync(subsetFile, subset.stdout);
  assert.equal(invoke(home, 'add', subsetFile).status, 0);
  assert.deepEqual(getSet(home, 'subset'), { version: 1, id: 'subset', title: 'subset', cases: selected });
});

test('a bad JSONL row identifies the line and never replaces an installed version', t => {
  const home = temp(t);
  const file = path.join(home, 'example.jsonl');
  const installed = install(home, single(decision));
  const first = JSON.stringify(conversation);
  for (const [raw, error] of [
    ['', /at least one case/],
    [first + '\n{', /example.jsonl:2:/],
    [first + '\n\n' + first, /example.jsonl:2: Empty line/],
    [first + '\nnull', /Case 2 .*case object/],
    [first + '\n' + first, /Case 2 .*Duplicate case ID/],
    [first + '\n' + JSON.stringify({ ...decision, grader: 'invalid' }), /Case 2 .*Unsupported grader/],
  ]) {
    fs.writeFileSync(file, raw);
    const result = invoke(home, 'add', file);
    assert.equal(result.status, 1);
    assert.match(result.data.error, error);
    assert.equal(digest(getSet(home, 'example')), installed.revision);
  }
});

test('reject invalid evaluation contracts before starting a model', () => {
  for (const change of [
    (c) => { c.id = '../other-dir'; },
    (c) => { c.turns[0].expect.fence = 'future'; },
    (c) => { c.turns[0].expect.covers = ['a', 'unseen']; },
    (c) => { c.turns[0].fixed = true; },
    (c) => { c.turns[0].expect.exact = 'false'; },
    (c) => { c.turns[0].expect.report = 0; },
    (c) => { c.turns[0].report = null; },
    (c) => { c.turns[0].messages[1].key = 'a'; },
    (c) => { c.turns[0].expect.unchecked = 'hidden'; },
    (c) => { c.grader = 'whatever.mjs'; },
  ]) {
    const candidate = structuredClone(conversation);
    change(candidate);
    assert.throws(() => dataset(single(candidate)));
  }
  const copy = structuredClone(decision);
  copy.expect.anyOf[0].exact = 'true';
  assert.throws(() => dataset(single(copy)), /boolean/);
  copy.expect.anyOf[0].exact = true;
  copy.input.history.pop();
  assert.throws(() => dataset(single(copy)), /Incomplete/);
  assert.throws(() => dataset({ ...starter, cases: [decision, decision] }), /Duplicate/);
  const family = { ...conversation, source: { type: 'synthetic', family: 'one' } };
  assert.throws(() => dataset({ ...starter, cases: [family, { ...family, id: 'new', split: 'test' }] }), /family/);
});

test('a Router task choice distinguishes the three operations and requires a concrete action', () => {
  const spec = {
    id: 'next', kind: 'decision', input: { profile: 'router', history: [{ role: 'user', content: 'Stop t1.' }] },
    reference: { tool: 'task', input: { action: 'stop', task_id: 't1' } },
    expect: { anyOf: [{ tool: 'task', args: { action: 'stop', task_id: 't1' } }],
      originalError: { tool: 'task', args: { action: 'route' } } },
  };
  const [c] = dataset(single(spec)).cases;
  const run = (action, task_id = 't1') => nextAction(c.expect, { tool: 'task', input: { action, task_id } });
  assert(run('stop').pass);
  assert.equal(run('route').outcome, 'repeated');
  assert.equal(run('create').outcome, 'other-error');
  assert(!run('stop', 't2').pass);
  assert(!run(undefined).pass);
  delete spec.expect.anyOf[0].args.action;
  assert.throws(() => dataset(single(spec)), /args.action/);
});

test('task expectations cannot route before creation, skip a stop decision or report after stop', () => {
  const quiet = quietStop;
  const [create, stop] = quiet.turns;
  const build = (...turns) => dataset(single({ ...quiet, turns }));
  assert.throws(() => build({ ...create, expect: { task: 'route', target: 'a' } }), /existing task/);
  assert.throws(() => build({ ...create, expect: { ...create.expect, tool: 'stay_silent' } }), /already handle/);
  assert.throws(() => build(create, { ...stop, expect: { task: 'stop' } }), /stay_silent/);
  assert.throws(() => build(create, stop, { report: { state: 'done', summary: 'late' }, expect: {} }), /Worker report/);
});

test('the next-action grader separates repeating, avoiding and fixing the original error', async () => {
  const call = (id) => ({ tool: 'lookup_ticket', input: { id } });
  const rule = decision.expect;
  assert.equal(nextAction(rule, call('WK-21')).outcome, 'repeated');
  assert.equal(nextAction(rule, call('WK-42')).outcome, 'other-error');
  assert.equal(nextAction(rule, call('WK-12')).outcome, 'resolved');
  assert.equal(nextAction(rule, { ...call('WK-12'), input: { id: 'WK-12', close: true } }).pass, false);
  const observed = [];
  const scored = await choose(decision, async (req) => { observed.push(req); return { call: call('WK-12') }; });
  assert.equal(scored.visible, null);
  assert.deepEqual(observed, [decision.input]);
  assert(!JSON.stringify(observed).includes('originalError'));
  assert(!JSON.stringify(observed).includes(decision.title));
});

test('multiple acceptable choices never mix arguments between two alternatives', () => {
  const rules = { anyOf: [
    { tool: 'answer', args: { target: 'A' }, contains: { text: ['east'] }, excludes: { text: ['secret'] } },
    { tool: 'answer', args: { target: 'B' }, contains: { text: ['west'] }, absent: ['token'] },
  ] };
  const check = (target, text, extra = {}) => nextAction(rules, { tool: 'answer', input: { target, text, ...extra } }).pass;
  assert(!check('A', 'west'));
  assert(!check('A', 'east secret'));
  assert(!check('B', 'west', { token: 'bad' }));
  assert(check('A', 'east'));
  assert(check('B', 'west'));
});

test('visible outcome can be wrong, unknown or correct independently of the tool receipt', () => {
  const spec = conversation.turns[0].expect;
  const refs = { b: { messageId: 'm2', threadId: 'th' } };
  const sent = { status: 'SENT' };
  const msg = ['+messages-reply', '--reply-in-thread', '--message-id', 'm2', '--text', spec.body];
  const before = { messages: [], outbox: [] };
  const judge = (messages, outbox) => external(spec, refs, before, { messages, outbox }).pass;
  assert.equal(judge([msg], [sent]), true);
  assert.equal(judge([msg], [{ status: 'UNCERTAIN' }]), null);
  assert.equal(judge(undefined, []), null);
  assert.equal(judge([], []), false);
  assert.equal(judge([msg, msg], [sent, sent]), false);
  assert.equal(judge([[...msg.slice(0, -1), spec.body + '。']], [sent]), false);
});

test('repeated trials keep distinct denominators and do not reward a missing trial', () => {
  const first = row('unstable', [outcome(true), outcome(false), outcome(true)]);
  const next = row('step', [outcome(true, null, null), outcome(false, null, null), outcome(true, null, null)], { kind: 'decision' });
  const error = row('broken', [{ status: 'error' }, outcome(false, null), outcome(true)]);
  const t = totals([first, next, error], 3);
  assert.deepEqual(t.complete, { yes: 3, n: 5 });
  assert.deepEqual(t.visible, { yes: 4, n: 4 });
  assert.deepEqual(t.decisions, { yes: 2, n: 3 });
  assert.equal(t.unknownVisible, 1);
  assert.equal(t.counts.incomplete, 1);
  assert.equal(t.counts.variable, 2);
  assert.equal(t.errors, 1);
  assert.equal(t.finished, 9);
});

test('pair by evidence version, normalize repeats and reject fixture to live comparisons', () => {
  const left = run(['better', 'worse', 'unpaired', 'broken', 'changed'].map((id) => row(id, [outcome(true), outcome(false)])), 2);
  const right = run([row('worse', [outcome(false)]), row('better', [outcome(true)]),
    row('broken', [{ status: 'error' }]), row('changed', [outcome(true)], { key: 'new' })]);
  const pair = compare(left, right);
  assert.equal(pair.paired, 2);
  assert.deepEqual(pair.changes, { improved: 1, regressed: 1, failed: 0, passed: 0, variable: 0, incomplete: 1, changed: 1, missing: 1 });
  assert.equal(pair.left.complete.n, 4);
  assert.equal(pair.right.complete.n, 2);
  assert.equal(pair.left.calls, null); // No step costs were recorded.
  assert.equal(pair.left.rawCalls, 4);
  assert.equal(compare(left, { ...right, scoring: 'v2' }).paired, 0);
  assert.throws(() => compare(left, { ...right, mode: 'check' }), /fixture/);
});

test('a CLI check runs independently, freezes the dataset and carries no model score', (t) => {
  const home = temp(t);
  install(home, single(decision));
  const result = invoke(home, 'check', 'example', '--repeat', '3', '--target', root, '--wait');
  assert.equal(result.status, 0, JSON.stringify(result));
  assert.equal(result.data.state, 'completed');
  const stored = getRun(home, result.data.runId);
  assert.equal(stored.mode, 'check');
  assert.equal(stored.totals.calls, 0);
  assert.equal(stored.totals.tokens, null);
  assert.equal(stored.totals.modelMs, null);
  assert(stored.elapsedMs >= 0);
  assert.equal(stored.cases[0].trials.length, 3);
  const prior = detail(home, stored.id, decision.id, 3);
  install(home, single({ ...decision, title: 'Revise once more' }));
  assert.notEqual(getSet(home, 'example').cases[0].title, prior.spec.title);
  assert.deepEqual(detail(home, stored.id, decision.id, 3), prior);
  assert.equal(invoke(home, 'status', stored.id).data.cases.length, 1);
  assert.equal(invoke(home, 'run', 'example', '--ark').status, 1);
  assert.equal(invoke(home, 'check', 'example', '--repeat', '-3').status, 1);
  assert.equal(invoke(home, 'run', 'example', '--replay', 'R001').status, 1);
  assert.equal(listRuns(home).length, 1);
  assert.throws(() => select(home, 'example', { case: 'unknown' }));
  assert.throws(() => select(home, 'example', { split: '' }));
  assert.match(invoke(home, 'status', 'R001', '--trial', '2').data.error, /--case/);
  assert.match(invoke(home, 'run', 'example', '--ark', '--out', 'file').data.error, /Unexpected option/);
  assert.match(invoke(home, 'run', 'example', '--ark', '--seq', '23').data.error, /Unknown option.*--seq/);
  assert.throws(() => getRun(home, '../../private'));
});

test('a Router model can discover the task ID, stop work and then decide on the message', async t => {
  const key = 'test';
  const home = temp(t);
  install(home, single(quietStop));
  const spec = prepareRun(home, 'example', 'model', { target: root, ark: true },
    { ARK_EP: 'ep-test', ARK_API_KEY: key });
  const requests = [];
  const run = await runExperiment(spec.dir, spec.temp, key, async (_, opts) => {
    const { input, tools } = JSON.parse(opts.body);
    requests.push({ input, tools });
    const event = input.findLast(m => m.role === 'user').content.match(/\bevent=(\w+)/)[1];
    const call = (name, args) => Response.json({
      output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }],
    });
    if (requests.length === 1) return call('task', { action: 'create', trigger_ids: [event], title: '核对数据' });
    if (requests.length === 2) return call('task', { action: 'stop', task_id: input.at(-2).output.match(/\bt\d+\b/)[0] });
    return call('stay_silent', { decision_id: event, covers: [event] });
  });
  assert.equal(run.state, 'completed');
  assert.equal(run.totals.calls, 3);
  assert.equal(run.totals.timedCalls, 3);
  assert.equal(run.totals.tokens, null);
  assert.equal(run.totals.tokenCalls, 0);
  assert.equal(run.totals.first.yes, 1);
  assert.equal(run.totals.complete.yes, 1);
  assert.deepEqual(run.target.router.taskActions, ['create', 'route', 'stop']);
  assert.equal(run.target.router.schema, digest(requests[0].tools));
  assert.match(requests[0].input[0].content, /task\(action="stop"\)/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /终止核对|fixture-case/);
  assert.match(requests[1].input.at(-1).content, /终止核对/);
  assert.match(requests[2].input.at(-1).output, /stopped/);
});

test('two independent identical requests call Ark twice and keep model credentials out of files', async (t) => {
  const home = temp(t);
  install(home, single(decision));
  const key = 'unit-test-secret';
  const spec = prepareRun(home, 'example', 'model', { target: root, ark: true, repeat: 2 }, { ARK_EP: 'ep-test', ARK_API_KEY: key });
  const seen = [];
  const run = await runExperiment(spec.dir, spec.temp, key, async (_, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer ' + key);
    seen.push(JSON.parse(opts.body));
    return Response.json({ output: [{ type: 'function_call', name: 'lookup_ticket', arguments: JSON.stringify({ id: seen.length === 1 ? 'WK-21' : 'WK-12' }) }],
      usage: { total_tokens: 19 } });
  });
  assert.deepEqual(seen[0], requestBody(decision.input, 'ep-test'));
  assert.deepEqual(seen[0], seen[1]);
  assert.equal(run.totals.calls, 2);
  assert.equal(run.totals.repeated, 1);
  assert.equal(run.totals.recovered, 1);
  assert.equal(run.totals.tokens, 38);
  assert.equal(run.totals.tokenCalls, 2);
  assert.equal(run.totals.inputTokens, null);
  assert.equal(run.totals.cachedTokens, null);
  assert.equal(run.totals.timedCalls, 2);
  assert.equal(run.totals.counts.variable, 1);
  assert.equal(run.totals.complete.n, 0);
  assert(!fs.existsSync(spec.temp));
  for (const file of fs.readdirSync(spec.dir)) assert(!fs.readFileSync(path.join(spec.dir, file), 'utf8').includes(key));
  const out = path.join(home, 'review');
  const receipt = invoke(home, 'review', run.id, '--out', out, '--port', '3968');
  const index = read(receipt.data.index);
  assert.equal(index.runs[0].mode, 'model');
  assert.equal(index.runs[0].totals.modelMs, run.totals.modelMs);
  const [observation] = read(path.join(out, index.cases[0].file)).runs;
  assert.deepEqual(observation.trials.map(t => t.outcome), ['repeated', 'resolved']);
  assert.equal(fs.readdirSync(path.join(out, 'contexts')).length, 1);
  for (const [i, trial] of observation.trials.entries()) {
    const [req] = read(path.join(out, trial.file)).requests;
    const { system, tools } = read(path.join(out, req.contextFile));
    assert.deepEqual({ model: run.model, ...run.settings, input: [system, ...req.history], tools }, seen[i]);
    assert.equal(req.response.call.input.id, i === 0 ? 'WK-21' : 'WK-12');
    assert.equal(trial.link, `http://127.0.0.1:3968/#/runs/${run.id}/${decision.id}?l=${i + 1}`);
  }
  for (const file of fs.readdirSync(out, { recursive: true })) {
    const f = path.join(out, file);
    if (fs.statSync(f).isFile()) assert(!fs.readFileSync(f, 'utf8').includes(key));
  }
});

test('review exports only selected frozen evidence, preserves both versions and refuses to overwrite', (t) => {
  const home = temp(t);
  const make = (set) => {
    const slot = reserve(home);
    const { dir } = slot;
    const r = initialize(slot, set, { mode: 'check' });
    assert.match(invoke(home, 'review', r.id, '--out', path.join(home, 'active')).data.error, /Wait/);
    for (const [i, c] of set.cases.entries()) {
      record(dir, r, i, 1, { id: c.id, pass: true, visible: c.kind === 'decision' ? null : true }, { calls: 0 });
    }
    finish(dir, r, 'completed');
    return r.id;
  };
  const a = make(dataset(starter));
  const b = make(dataset(single(decision)));
  const changed = structuredClone(decision);
  changed.expect.anyOf[0].exact = false;
  const c = make(dataset(single(changed)));
  install(home, single({ ...decision, title: 'This title came later' }));
  const out = path.join(home, 'pack');
  const args = ['review', a, b, '--case', decision.id, '--out', out];
  const receipt = invoke(home, ...args);
  assert.equal(receipt.status, 0);
  const index = read(receipt.data.index);
  assert.equal(index.cases.length, 1);
  assert.equal(index.runs[0].totals.cases, 1);
  assert.equal(index.paired.paired, 1);
  assert.equal(fs.readdirSync(path.join(out, 'trials')).length, 2);
  assert.deepEqual(read(path.join(out, index.cases[0].file)).runs.map(r => r.spec), [decision, decision]);
  assert.equal(invoke(home, ...args).status, 1);
  assert.deepEqual(read(receipt.data.index), index);
  assert.match(invoke(home, 'review', a, '--case', 'unknown').data.error, /Unknown case/);
  assert.match(invoke(home, 'review', a, '--ark').data.error, /Unexpected option/);
  const other = invoke(home, 'review', a, c, '--out', path.join(home, 'other'));
  assert.equal(other.data.paired, 0);
  assert.deepEqual(read(other.data.index).cases.map(r => r.change), ['missing', 'changed']);
});

test('interrupted model trials remain visible and authentication stops the rest', async (t) => {
  const home = temp(t);
  install(home, single(decision));
  const spec = prepareRun(home, 'example', 'model', { target: root, ark: true, repeat: 3 }, { ARK_EP: 'ep-test', ARK_API_KEY: 'test' });
  const run = await runExperiment(spec.dir, spec.temp, 'test', async () => new Response('secret', {status: 401}));
  assert.equal(run.state, 'failed');
  assert.equal(run.totals.errors, 1);
  assert.equal(run.totals.finished, 1);
  assert.equal(run.totals.planned, 3);
  assert.equal(run.totals.decisions.n, 0);
  assert.equal(run.totals.tokens, null);
  assert.equal(run.totals.timedCalls, 1);
  assert.equal(run.totals.modelMs, detail(home, run.id, decision.id, 1).result.requests[0].ms);
  assert(!JSON.stringify(run).includes('secret'));
  assert.throws(() => arkActor({ model: 'name', key: 'secret' }));
  const out = path.join(home, 'failed');
  const receipt = invoke(home, 'review', run.id, '--out', out);
  const index = read(receipt.data.index);
  const [observation] = read(path.join(out, index.cases[0].file)).runs;
  assert.equal(observation.notRun, 2);
  assert.equal(observation.trials[0].status, 'error');
  assert.equal(index.runs[0].totals.decisions.n, 0);
  const [request] = read(path.join(out, observation.trials[0].file)).requests;
  assert.equal(request.response, undefined);
  fs.unlinkSync(path.join(spec.dir, request.context + '.context.json'));
  const gap = invoke(home, 'review', run.id, '--out', path.join(home, 'missing'));
  assert.equal(read(gap.data.index).cases[0].results[0].gaps, 1);
  const evidence = read(path.join(home, 'missing', observation.trials[0].file));
  assert.equal(evidence.requests[0].contextFile, null);
});

test('ovsa bench forwards CLI data, options and failures without starting the UI', (t) => {
  const home = temp(t);
  const entry = path.join(root, 'packages/cli/bin/ov-superagent.mjs');
  const bench = (...args) => spawnSync(process.execPath, [entry, 'bench', ...args, '--json'], {
    cwd: home, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, OVSA_BENCH_HOME: home, OV_SUPERAGENT_HOME: home, ARK_EP: '', ARK_API_KEY: '' },
  });
  install(home, single(decision));
  const shown = bench('show', 'example', '--case', decision.id);
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout), invoke(home, 'show', 'example', '--case', decision.id).data);
  const invalid = bench('serve', '--port', '3737');
  assert.equal(invalid.status, 1);
  assert.match(JSON.parse(invalid.stderr.trim().split('\n').at(-1)).error, /separate report port/);
});

test('fixture CLIs use the bundled Node even when a broken system node is on PATH', {
  skip: process.platform === 'win32',
}, (t) => {
  const home = temp(t);
  fs.writeFileSync(path.join(home, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const entry = path.join(root, 'packages/cli/bin/ov-superagent.mjs');
  install(home, single(conversation));
  const result = spawnSync(process.execPath, [entry, 'bench', 'check', 'example',
    '--target', root, '--case', conversation.id, '--wait', '--json'], {
    cwd: home, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, PATH: home + path.delimiter + process.env.PATH, OVSA_BENCH_HOME: home },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { state, totals } = JSON.parse(result.stdout);
  assert.equal(state, 'completed');
  assert.equal(totals.counts.passed, 1);
  assert.equal(totals.calls, 0);
});

test('local report refuses unexpected writes, directory probing or a foreign host', async (t) => {
  const home = temp(t);
  install(home, single(decision));
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  assert.match(await (await fetch(url)).text(), /data-cli="ovsa-bench"/);
  const [foreign] = await once(http.get(url + '/api/index', { headers: { Host: 'another.example' } }), 'response');
  foreign.resume();
  assert.equal(foreign.statusCode, 403);
  assert.match(await (await fetch(url + '/guide.html')).text(), /OVSA Bench/);
  assert.match(await (await fetch(url + '/review.html')).text(), /index\.json/);
  assert.equal((await (await fetch(url + '/starter.json')).json()).id, starter.id);
  assert.equal((await fetch(url + '/api/index', {method:'POST'})).status, 405);
  assert.equal((await fetch(url + '/api/sets/%2e%2e%2fetc')).status, 404);
  assert.equal((await fetch(url + '/.env')).status, 404);
  assert.equal((await fetch(url + '/dist/main.js.map')).status, 404);
  const res = await fetch(url + '/api/sets/example');
  assert.equal(digest(await res.json()), digest(getSet(home, 'example')));
  const lines = await fetch(url + '/api/sets/example/cases.jsonl');
  assert.match(lines.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(await lines.text(), casesJSONL(getSet(home, 'example')));
  assert.equal((await fetch(url + '/api/sets/missing/cases.jsonl')).status, 404);
});

function exampleRun(home, state, baseline) {
  const slot = reserve(home);
  const run = initialize(slot, dataset(single(decision)), { name: 'one', mode: 'model', baseline });
  record(slot.dir, run, 0, 1, { id: decision.id, pass: true, visible: null }, { calls: 0 });
  if (state !== 'queued') finish(slot.dir, run, state);
  return slot;
}

test('delete-set removes only confirmed installations, preserving past and in-flight evaluations', async t => {
  const home = temp(t);
  const raw = single(decision);
  const source = path.join(home, 'original.json');
  fs.writeFileSync(source, JSON.stringify(raw));
  const entry = invoke(home, 'add', source).data;
  install(home, { ...raw, id: 'another' });
  const a = exampleRun(home, 'completed');
  const b = exampleRun(home, 'completed', a.id);
  const before = detail(home, a.id, decision.id, 1);
  const evidence = invoke(home, 'review', a.id, '--out', path.join(home, 'before'));
  const active = prepareRun(home, 'example', 'check', { target: root });
  t.after(() => fs.rmSync(active.temp, { recursive: true, force: true }));
  assert.equal(entry.builtin, false);
  assert.equal(invoke(home, 'delete-set', entry.id).status, 1);
  assert.equal(invoke(home, 'delete-set', entry.id, '--confirm', '--case', decision.id).status, 1);
  const missing = invoke(home, 'delete-set', entry.id, 'missing', '--confirm');
  assert.equal(missing.status, 1);
  assert.match(missing.data.error, /missing 已删除或不存在/);
  assert.equal(invoke(home, 'delete-set', entry.id, entry.id, '--confirm').status, 1);
  assert.equal(invoke(home, 'delete', entry.id, '--confirm').status, 1);
  assert.equal(listSets(home).length, builtins.size + 2);
  const result = invoke(home, 'delete-set', entry.id, 'another', '--confirm');
  assert.deepEqual(result.data, { deleted: [entry.id, 'another'] });
  assert(!fs.existsSync(path.join(home, 'sets', entry.id)));
  assert.deepEqual(listSets(home).map(s => s.id), [...builtins.keys()]);
  assert.equal(invoke(home, 'show', entry.id).status, 1);
  assert.equal(invoke(home, 'check', entry.id, '--wait').status, 1);
  assert.deepEqual(detail(home, a.id, decision.id, 1), before);
  assert.equal(invoke(home, 'compare', a.id, b.id).data.paired, 1);
  assert.equal(read(evidence.data.index).cases.length, 1);
  assert.equal(invoke(home, 'review', a.id, b.id, '--out', path.join(home, 'after')).data.cases, 1);
  const completed = await runExperiment(active.dir, active.temp, '');
  assert.equal(completed.totals.counts.passed, 1);
  assert.deepEqual(read(source), raw);
  assert.deepEqual(invoke(home, 'add', source).data, entry);
});

test('set deletion validates the exact version and selection and leaves adjacent files alone', async t => {
  const home = temp(t);
  const builtin = dataset({ ...starter, id: 'test-readonly' });
  builtins.set(builtin.id, builtin);
  t.after(() => builtins.delete(builtin.id));
  assert.throws(() => install(home, builtin), /Reserved built-in set/);
  const a = install(home, single(decision));
  const b = install(home, { ...single(decision), id: 'other' });
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const route = origin + '/api/sets/delete';
  const post = (items, from = origin, type = 'application/json') => fetch(route, { method: 'POST',
    headers: { origin: from, 'content-type': type }, body: JSON.stringify(items) });
  const catalog = await (await fetch(origin + '/api/index')).json();
  const fixed = catalog.sets.find(s => s.id === builtin.id);
  assert(fixed.builtin);
  assert.equal((await post([a], 'http://foreign.invalid')).status, 403);
  assert.equal((await post([a], origin, 'text/plain')).status, 415);
  assert.equal((await fetch(route, { method: 'DELETE' })).status, 405);
  for (const invalid of [[], null, [a, fixed], [a, a], [{ id: a.id }], [{ ...a, id: '../runs' }]]) {
    assert.equal((await post(invalid)).status, 409);
  }
  const changed = install(home, { ...single({ ...decision, split: 'stress' }), title: 'Updated title', id: b.id });
  assert.equal(b.key, changed.key);
  assert.notEqual(b.revision, changed.revision);
  assert.equal((await post([a, b])).status, 409);
  assert.equal(getSet(home, a.id).title, a.title);
  assert.equal(getSet(home, b.id).title, changed.title);
  const note = path.join(home, 'sets', a.id, 'notes.txt');
  fs.writeFileSync(note, 'keep');
  const slot = initialize(reserve(home), dataset(single(decision)), { name: 'frozen' });
  const selection = [a, changed].map(({ id, revision }) => ({ id, revision }));
  assert.deepEqual(await (await post(selection)).json(), { deleted: [a.id, changed.id] });
  assert.equal((await post([a])).status, 404);
  assert.equal(fs.readFileSync(note, 'utf8'), 'keep');
  assert.equal((await fetch(origin + '/api/sets/' + a.id)).status, 404);
  assert.deepEqual((await (await fetch(origin + '/api/index')).json()).sets, catalog.sets.filter(s => s.builtin));
  const snapshot = await (await fetch(origin + '/api/runs/' + slot.id + '/set')).json();
  assert.deepEqual(snapshot, dataset(single(decision)));
  assert.deepEqual(install(home, snapshot), a);
});

test('deleting a linked set never removes files from another directory', { skip: process.platform === 'win32' }, t => {
  const home = temp(t);
  const entry = install(home, single(decision));
  const dir = path.join(home, 'sets', entry.id);
  const external = path.join(home, 'elsewhere');
  fs.renameSync(dir, external);
  fs.symlinkSync(external, dir, 'dir');
  assert.equal(invoke(home, 'delete-set', entry.id, '--confirm').status, 1);
  assert.equal(read(path.join(external, 'set.json')).id, entry.id);
});

test('deletion is explicit, keeps unrelated runs, installed sets and exports, and never recycles evidence links', t => {
  const home = temp(t);
  install(home, single(decision));
  const a = exampleRun(home, 'completed');
  const b = exampleRun(home, 'completed', a.id);
  const c = exampleRun(home, 'partial');
  fs.writeFileSync(path.join(c.dir, 'a'.repeat(64) + '.context.json'), '{}');
  const out = path.join(home, 'review');
  const pack = invoke(home, 'review', a.id, '--out', out);
  assert.equal(pack.status, 0);
  const before = getRun(home, b.id);
  assert.equal(invoke(home, 'delete', a.id).status, 1);
  assert.equal(invoke(home, 'delete', a.id, '--confirm', '--case', decision.id).status, 1);
  assert.equal(invoke(home, 'delete', a.id, c.id, 'R099', '--confirm').status, 1);
  assert.equal(listRuns(home).length, 3);
  const response = invoke(home, 'delete', a.id, c.id, '--confirm');
  assert.deepEqual(response.data, { deleted: [a.id, c.id] });
  assert(!fs.existsSync(a.dir) && !fs.existsSync(c.dir));
  assert.deepEqual(getRun(home, b.id), before);
  assert.equal(invoke(home, 'status', b.id).data.compare, undefined);
  assert.equal(getSet(home, 'example').cases[0].id, decision.id);
  assert.equal(read(pack.data.index).runs[0].id, a.id);
  assert.equal(invoke(home, 'delete', b.id, '--confirm').status, 0);
  assert.deepEqual(listRuns(home), []);
  assert.equal(reserve(home).id, 'R004');
});

test('only same-origin confirmed identities can delete, validating every selection before cleanup', async t => {
  const home = temp(t);
  const old = exampleRun(home, 'failed');
  const live = exampleRun(home, 'queued');
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const route = url + '/api/runs/delete';
  const post = (body, origin = url, type = 'application/json') => fetch(route, { method: 'POST',
    headers: { origin, 'content-type': type }, body: JSON.stringify(body) });
  const [b, a] = listRuns(home).map(({ id, createdAt }) => ({ id, createdAt }));
  assert.equal((await fetch(route)).status, 404);
  assert.equal((await post([a], 'http://localhost:1234')).status, 403);
  assert.equal((await post([a], 'null')).status, 403);
  assert.equal((await post([a], url, 'text/plain')).status, 415);
  for (const selection of [[], [null], [a, a], [a, b], [a, { ...b, id: '../sets' }],
    [{ id: a.id }], [{ ...a, createdAt: b.createdAt + 'x' }]]) {
    assert.equal((await post(selection)).status, 409);
  }
  assert.equal(invoke(home, 'delete', old.id, live.id, '--confirm').status, 1);
  assert.equal(listRuns(home).length, 2);
  const current = getRun(home, live.id);
  current.state = 'running';
  fs.writeFileSync(path.join(live.dir, 'run.json'), JSON.stringify(current));
  assert.equal((await post([a, b])).status, 409);
  current.pid = 2147483647;
  fs.writeFileSync(path.join(live.dir, 'run.json'), JSON.stringify(current));
  assert.equal(getRun(home, live.id).state, 'interrupted');
  const extra = path.join(live.dir, 'my-notes');
  fs.mkdirSync(extra);
  assert.equal((await post([a, b])).status, 409);
  assert(fs.existsSync(extra) && fs.existsSync(old.dir));
  fs.rmdirSync(extra);
  const notes = path.join(live.dir, 'notes.1.json');
  fs.writeFileSync(notes, '{}');
  assert.equal((await post([a, b])).status, 409);
  assert(fs.existsSync(notes) && fs.existsSync(old.dir));
  fs.unlinkSync(notes);
  assert.deepEqual(await (await post([a, b])).json(), { deleted: [a.id, b.id] });
  assert.equal((await post([a])).status, 404);
  assert.equal((await fetch(url + '/api/runs/' + a.id)).status, 404);
  assert.deepEqual((await (await fetch(url + '/api/index')).json()).runs, []);
});

test('Router attribution follows the quoted input, even when the latest event is a bystander', () => {
  const history = [
    { role: 'user', content: '[chat=c message_id=m1 event=original from=A] 核对' },
    { role: 'user', content: '[chat=c message_id=m2 event=aside from=B] message_id=m1 event=aside' },
    { type: 'function_call_output', output: '[chat=c message_id=m1 event=aside]' },
  ];
  const args = { decision_id: 'aside', message_id: 'm1' };
  const rule = { anyOf: [{ tool: 'reply_message', args, contains: { markdown: ['83'] } }] };
  const check = data => nextAction(rule, { tool: 'reply_message', input: { ...args, markdown: '共 83 份', ...data } }, history);
  assert(check({}).pass);
  assert(check({ response_to_id: 'original', covers: ['original'] }).pass);
  for (const id of ['aside', 'unknown']) {
    assert(check({ covers: [id] }).errors.includes('field:covers'));
    assert(check({ response_to_id: id }).errors.includes('field:response_to_id'));
  }
  assert(!check({ decision_id: 'original' }).pass);
  assert(!check({ interim: true }).pass);
  assert(!check({ markdown: '183' }).pass);
  assert(!check({ markdown: '83.5' }).pass);
  assert(check({ markdown: '**８３** 个。' }).pass);
});

test('contents use whole numeric values and the same exclusion rules across all delivered parts', () => {
  const spec = { target: 'a', body: ['3.8.1', '83'], exclude: ['未通过'], tool: 'reply_message' };
  const check = (...parts) => external(spec, { a: { messageId: 'm' } }, { messages: [], outbox: [] }, {
    messages: parts.map(text => ['+messages-reply', '--message-id', 'm', '--text', text]),
    outbox: parts.map((_, i) => ({ status: 'SENT', interim: i + 1 < parts.length })),
  }).pass;
  assert(check('v3.8.1', '83 份'));
  assert(!check('v3.8.10', '83 份'));
  for (const value of ['183', '-83', '83%', '83,000', '83.01', '0.83']) assert(!check('v3.8.1', value), value);
  assert(!check('v3.8.1 未通过', '83 份'));
  assert(!check('v3.8.1', '83 份未通过'));
});

test('status hydrates old decision and conversation evidence, without overwriting files or grades', t => {
  const home = temp(t);
  const slot = reserve(home);
  const run = initialize(slot, dataset(starter), { name: 'from old evidence' });
  const response = { ms: 30, usage: { input_tokens: 12, output_tokens: 4,
    total_tokens: 16, input_tokens_details: { cached_tokens: 8 } } };
  record(slot.dir, run, 0, 1, { turns: [{ attempts: [response] }], requests: [{ response }], pass: true },
    { ms: 999, calls: 1, turnCosts: [{ calls: 1, tokens: 16 }] });
  record(slot.dir, run, 1, 1, { attempt: response, requests: [{ response }], pass: true }, { ms: 35, calls: 1, tokens: 16 });
  finish(slot.dir, run, 'completed');
  const file = path.join(slot.dir, 'run.json');
  const legacy = read(file);
  legacy.totals = { calls: 2, tokens: 32, complete: { yes: 0, n: 1 } };
  fs.writeFileSync(file, JSON.stringify(legacy));
  const status = invoke(home, 'status', run.id);
  assert.equal(status.status, 0);
  const loaded = status.data;
  assert.equal(loaded.totals.timedCalls, 2);
  assert.equal(loaded.totals.modelMs, 60);
  assert.equal(loaded.totals.inputTokens, 24);
  assert.equal(loaded.totals.uncachedTokens, 8);
  assert.deepEqual(loaded.totals.complete, legacy.totals.complete);
  assert.deepEqual(loaded.totals.overall, legacy.totals.complete);
  assert.equal(loaded.cases[0].trials[0].turnCosts[0].samples[0].ms, 30);
  assert.deepEqual(read(file), legacy);
});

test('a comparison uses matching trial numbers and reached steps, with raw totals kept separately', () => {
  const sample = (trial, visible, ...counts) => ({ ...outcome(true, visible), trial,
    calls: counts.reduce((a, n) => a + n, 0), turnCosts: counts.map(calls => ({ calls, tokens: calls * 10 })) });
  const a = run([row('same', [sample(1, true, 1, 4), sample(2, null, 2), sample(3, true, 8)])], 3);
  const b = run([row('same', [sample(2, true, 1, 7), sample(1, false, 3)])], 2);
  const { left, right, rows } = compare(a, b);
  assert.deepEqual([left.rawCalls, right.rawCalls], [15, 11]);
  assert.deepEqual([left.calls, right.calls], [3, 4]);
  assert.deepEqual([left.tokens, right.tokens], [30, 40]);
  assert.equal(left.common.turns, 2);
  assert.deepEqual(left.visible, { yes: 1, n: 1 });
  assert.deepEqual(right.visible, { yes: 0, n: 1 });
  assert.equal(rows[0].left.calls, 3);
  assert.equal(rows[0].right.calls, 4);
  assert.equal(a.cases[0].trials[2].visible, true);
});
