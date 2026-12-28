// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// Run with npm run test:desktop. The fixtures live in an empty home and are
// intentionally simple. The browser must not depend on a local evaluation run.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { builtins } from '../dataset-files.mjs';
import { dataset } from '../dataset.mjs';
import { quietStop, lateCancel } from '../../message-decision-e2e/fixtures.mjs';
import { createReportServer } from '../server.mjs';
import { reserve, initialize, record, finish, install, getSet, listSets } from '../storage.mjs';

// Enough rows to exercise selection across pages, including one forced retry.
const builtin = dataset({ version: 1, id: 'ui-sample', title: 'UI example',
  cases: Array.from({ length: 30 }, (_, i) => ({
    ...(i === 29 ? lateCancel : quietStop), id: 'sample-' + i, title: 'Case ' + i,
    group: i === 1 ? 'all-failed' : 'category-' + (i % 8), source: { type: 'synthetic', prs: [i < 26 ? 123 : 456] },
  })),
});

test.beforeEach(t => {
  builtins.set(builtin.id, builtin);
  t.after(() => builtins.delete(builtin.id));
});

function fixture(home, baseline, set = builtin) {
  const slot = reserve(home);
  const run = initialize(slot, set, {
    name: baseline ? '调整后' : '原始版本', baseline, model: 'ep-test',
    target: { commit: '0123456789', checkout: 'fixture' },
  });
  for (const [i, c] of set.cases.entries()) {
    const pass = Boolean(baseline) || i !== 1;
    const first = c.turns.some(turn => !turn.fixed && turn.during) ? null : pass;
    const sample = { tokens: 100, inputTokens: 90, cachedTokens: 70, outputTokens: 10, ms: 1500 };
    const costs = [{ calls: pass ? 1 : 2, tokens: pass ? 100 : 200, samples: pass ? [sample] : [sample, sample] }];
    if (!pass) costs.push({ calls: 1, tokens: 100, samples: [sample] });
    record(slot.dir, run, i, 1, { pass, visible: true, first, execution: pass, errors: pass ? [] : ['covers'] },
      { calls: pass ? 1 : 3, turnCosts: costs });
  }
  finish(slot.dir, run, 'completed');
  return run.id;
}

test('desktop comparison, reproducible case link, command preview and guide', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-web-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const a = fixture(home);
  const b = fixture(home, a);
  const server = createReportServer(home, 'ovsa bench');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const errors = [];
  for (const width of [1280, 1920]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.lastCopy = text; } } });
    });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => { if (!r.ok()) errors.push(r.url()); });
    page.on('request', (r) => { if (r.method() !== 'GET' || !r.url().startsWith(root + '/')) errors.push(r.url()); });
    await page.goto(root + '/#/');
    const cards = page.locator('.metrics');
    const first = cards.locator('.breakdown-row').filter({ hasText: '一次通过' });
    assert.match(await first.innerText(), /28\/29[\s\S]*29\/29/);
    assert.doesNotMatch(await cards.innerText(), /综合通过率|下一步正确|成对通过率|高风险题|已知错误纠正/);
    assert.match(await cards.innerText(), /内部执行正确/);
    await page.locator('details.usage summary').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    for (const [name, definition, example] of [
      ['完整通过', '允许中途纠错', '旁人的插话'],
      ['用户可见结果', '按要求不回复', '原话题'],
      ['一次通过', '每个动作都无需重试', '先派发任务'],
      ['模型调用', '执行工具本身不计', '共计 2 次'],
    ]) {
      const trigger = page.getByRole('button', { name: name + '的计算方法' });
      await trigger.click();
      const explanation = page.getByRole('dialog', { name: name + '的计算方法' });
      assert((await explanation.innerText()).includes(definition));
      assert((await explanation.innerText()).includes(example));
      if (name === '一次通过') assert.match(await explanation.innerText(), /A 有 1 次对话未计入。B 有 1 次对话未计入/);
      await page.keyboard.press('Escape');
      await explanation.waitFor({ state: 'hidden' });
    }
    await cards.getByRole('link', { name: /改善/ }).click();
    await page.waitForURL(/filter=improved/);
    await page.getByRole('table', { name: '题目明细' }).waitFor();
    assert.equal(await page.getByRole('table', { name: '题目明细' }).locator('tbody tr').count(), 1);
    await page.goto(root + '/#/compare/' + a + '/' + b);
    await page.locator('.chart-body svg.recharts-surface').first().waitFor();
    const usage = page.locator('details.usage');
    assert.match(await usage.innerText(), /3,000\s+−3.2%/);
    await usage.locator('summary').click();
    await page.getByText('共同执行 30 个对话步骤，调用 31 → 30 次', { exact: true }).waitFor();
    await page.getByText('可比题实际总调用 32 → 30 次', { exact: false }).waitFor();
    assert.match(await usage.innerText(), /3,100\s+3,000/);
    assert.match(await usage.innerText(), /620\s+600/);
    assert.match(await usage.innerText(), /46.5 秒\s+45 秒/);
    await usage.locator('summary').click();
    await page.getByRole('button', { name: 'Token变化' }).click();
    await page.getByRole('button', { name: 'Token变化' }).click();
    assert.match(await page.getByRole('table', { name: '题目明细' }).locator('tbody tr').first().innerText(), /sample-1\b/);
    const groups = page.locator('.chart-body');
    assert.equal(await groups.locator('.recharts-yAxis .recharts-cartesian-axis-tick').count(), 9);
    await groups.getByText('0/1', { exact: true }).waitFor();
    assert(await groups.evaluate(el => el.scrollHeight <= el.clientHeight), 'All nine groups should fit without scrolling');
    assert.equal(await page.locator('.case-cell').count(), builtin.cases.length);
    await page.getByRole('button', { name: '复制复审指令' }).click();
    const pair = await page.evaluate(() => window.lastCopy);
    assert(pair.includes('ovsa bench review ' + a + ' ' + b + ' --port ' + server.address().port + ' --json'));
    assert(!pair.includes('--ark'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.locator('.matrix-legend button').filter({ hasText: '改善' }).click();
    await page.waitForURL(/filter=improved/);
    const row = page.getByRole('row').filter({ hasText: 'sample-1' });
    await row.click();
    await page.waitForURL(/sample-1\?filter=improved/);
    await page.reload();
    const drawer = page.locator('[data-slot=sheet-content]');
    for (const name of ['完整流程失败', '完整流程通过']) await drawer.getByText(name, { exact: true }).waitFor();
    assert.match(await drawer.locator('.usage summary').innerText(), /200 → 100/);
    assert.match(await drawer.innerText(), /300 Token/);
    await drawer.getByRole('button', { name: '复制复审指令' }).click();
    assert((await page.evaluate(() => window.lastCopy)).includes('review ' + a + ' ' + b + ' --case sample-1 '));
    await drawer.getByRole('button', { name: '关闭' }).click();
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('table', { name: '题目明细' }).locator('tbody tr').count(), 1);
    await page.getByRole('button', { name: '生成运行命令' }).click();
    await page.locator('.commandline code').waitFor();
    assert.match(await page.locator('.commandline code').textContent(), /ovsa bench check ui-sample --target \. --repeat 1/);
    for (const [name, option] of [['分立工具', 'split'], ['合并工具', 'compact'], ['沿用被测版本', '']]) {
      await page.getByRole('tab', { name }).click();
      const command = await page.locator('.commandline code').textContent();
      assert.equal(command.match(/--tools (\w+)/)?.[1] ?? '', option);
    }
    await page.goto(root + '/#/runs/' + b);
    await page.getByRole('button', { name: '复制复审指令' }).click();
    assert((await page.evaluate(() => window.lastCopy)).includes('review ' + b + ' --port '));
    await page.goto(root + '/guide.html#agent');
    assert.match(await page.locator('#agent-check').innerText(), /ovsa_bench_cli review/);
    await page.locator('#agent a[href="review.html"]').click();
    assert.match(await page.locator('body').innerText(), /index\.json/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.goto(root + '/guide.html');
    await page.locator('aside a[href="#architecture"]').click();
    await page.waitForURL(/#architecture$/);
    await page.locator('.bench-map').waitFor();
    await page.locator('aside a[href="#walkthrough"]').click();
    const step = page.locator('#walkthrough article:visible');
    assert.match(await step.innerText(), /during/);
    await page.locator('label[for="retry"]').click();
    assert.match(await step.innerText(), /stale_decision/);
    await page.keyboard.press('ArrowRight');
    assert.match(await step.innerText(), /pass = false/);
    await page.goto(root + '/guide.html#grade');
    await page.locator('label[for="revise"]').click();
    await page.locator('.example.revisions').waitFor();
    assert.equal(await page.locator('.example.asides').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const manual = await page.locator('body').textContent();
    assert.doesNotMatch(manual, /发布流水线|\d+\s*题\s*↗/);
    assert.equal(await page.locator('a[href^="./#/sets/"]').count(), 0);
    const download = page.waitForEvent('download');
    await page.locator('#start a[download="starter.json"]').click();
    const sample = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
    assert((await page.locator('#quick-check').innerText()).includes('--case ' + sample.cases[0].id));
    await page.goto(root + '/#/sets/ui-sample/sample-0');
    const steps = page.locator('.scenario .requirement');
    await steps.last().waitFor();
    assert.match(await steps.first().innerText(), /新建任务.*消息 A/);
    assert.match(await steps.last().innerText(), /停止任务，然后不回复.*处理 B/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.close();
  }
  assert.deepEqual(errors, []);
});

test('custom tag dimensions drive selection, drill-down, totals, commands and comparison without relabeling values', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-tags-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const labels = [
    { domain: 'memory', stage: ['新建', '等待'] },
    { domain: 'failed', stage: ['新建', '等待'] },
    { domain: 'memory', stage: '新建' },
    { domain: 'memory', stage: '等待' },
    { domain: '选项'.repeat(50), stage: '特殊值 &=+?#' },
    undefined,
  ];
  const set = dataset({ ...builtin, id: 'arbitrary', title: '状态测试',
    cases: labels.map((tags, i) => ({ ...builtin.cases[i], tags })) });
  install(home, set);
  const a = fixture(home, null, set), b = fixture(home, a, set);
  const server = createReportServer(home, 'ovsa bench');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 900 } });
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.lastCopy = text; } } });
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const tag = value => page.locator('.tag-option').filter({ has: page.getByText(value, { exact: true }) });
  const selected = n => page.locator('.tag-total').filter({ hasText: n + ' / 6 题' }).waitFor();
  await page.goto(root + '/#/sets/arbitrary');
  await selected(6);
  assert.equal(await tag('failed').count(), 1);
  assert.doesNotMatch(await page.locator('.tag-panel').innerText(), /能力|场景|会话历史/);
  await tag('新建').click();
  await tag('等待').click();
  await selected(4);
  await page.getByRole('combobox', { name: '同组标签匹配方式' }).click();
  await page.getByRole('option', { name: '同组全部满足' }).click();
  await selected(2);
  await tag('failed').click();
  await selected(1);
  await page.reload();
  await selected(1);
  assert.equal(await page.locator('tbody tr td').first().innerText(), '2');
  await page.getByRole('button', { name: /生成运行命令/ }).click();
  assert.match(await page.locator('.commandline code').textContent(), /--case sample-1 /);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '清除标签' }).click();
  await tag('特殊值 &=+?#').click();
  await selected(1);
  assert.equal(new URLSearchParams(page.url().split('?')[1]).get('tag'), 'stage=特殊值 &=+?#');
  await page.goto(root + '/#/runs/' + a + '?tag=domain%3Dmemory');
  await page.locator('.score-values').getByText('3/3', { exact: true }).waitFor();
  assert.equal(await page.locator('.case-cell').count(), 3);
  await page.locator('.case-cell').first().click();
  const drawer = page.locator('[data-slot="sheet-content"]');
  await drawer.locator('.case-labels').getByText('memory').waitFor();
  await drawer.getByRole('button', { name: '下一题' }).click();
  await page.waitForURL(/sample-2\?tag=/);
  await drawer.getByRole('button', { name: '关闭' }).click();
  await selected(3);
  await page.locator('.visuals').getByRole('combobox', { name: '按标签分组' }).click();
  await page.getByRole('option', { name: 'stage' }).click();
  await page.locator('.chart-body [aria-label*="新建 2/2"]').first().waitFor({ state: 'attached' });
  await page.goto(root + '/#/compare/' + a + '/' + b + '?tag=stage%3D新建');
  await page.locator('.score-values').filter({ hasText: '2/3' }).waitFor();
  assert.match(await page.locator('.score-values').innerText(), /3\/3/);
  await page.getByRole('button', { name: '复制复审指令' }).click();
  assert.match(await page.evaluate(() => window.lastCopy), /--case sample-0,sample-1,sample-2 /);
  await page.locator('.distribution-links').getByText(/改善/).click();
  await page.waitForURL(/tag=.*filter=improved/);
  await page.locator('tbody tr').filter({ hasText: 'sample-1' }).waitFor();
  assert.equal(await page.locator('#cases tbody tr').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1120);
  await page.goto(root + '/#/sets/arbitrary?tag=broken');
  await selected(0);
  assert(await page.getByRole('button', { name: /生成运行命令/ }).isDisabled());
  await page.getByRole('button', { name: '清除标签' }).click();
  await selected(6);
  await page.goto(root + '/#/sets/ui-sample');
  await page.getByRole('combobox', { name: '按分类筛选' }).waitFor();
  assert.equal(await page.locator('.tag-panel').count(), 0);
  assert.deepEqual(errors, []);
});

test('custom decision sets opt into pairs without Router-specific scores or a focus description', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-custom-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const example = JSON.parse(fs.readFileSync(new URL('../examples/author.json', import.meta.url))).cases.find(c => c.kind === 'decision');
  const source = { type: 'history', reviewed: true, family: 'topic', from: 1, before: 3, evidence: [{ id: 2 }], limits: ['test'] };
  const set = dataset({ version: 1, id: 'tickets', title: '工单处理', cases: ['first', 'second', 'third'].map(id => ({
    ...example, id, title: id, source, pair_id: id === 'third' ? undefined : 'ticket-number',
  })) });
  install(home, set);
  const ids = [];
  for (const name of ['base', 'candidate']) {
    const slot = reserve(home);
    const run = initialize(slot, set, { name, target: { commit: 'test' } });
    ids.push(run.id);
    for (const [i, c] of set.cases.entries()) record(slot.dir, run, i, 1, {
      pass: i !== 0 || name === 'candidate', attempt: { call: c.reference }, errors: [],
    }, { calls: 1 });
    finish(slot.dir, run, 'completed');
  }
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 850 } });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(root + '/#/');
  const metrics = page.locator('.metrics');
  assert.match(await metrics.innerText(), /下一步正确[\s\S]*成对通过率[\s\S]*0\/1[\s\S]*1\/1/);
  assert.doesNotMatch(await metrics.innerText(), /综合通过率|完整通过|用户可见|内部执行|高风险|一次通过/);
  assert.equal(await page.locator('.spot-head .open').getAttribute('href'), '#/compare/' + ids.join('/'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1120);
  await page.getByPlaceholder('搜实验、版本或模型').fill('candidate');
  await page.getByText('实验概览', { exact: true }).waitFor();
  assert.doesNotMatch(await metrics.innerText(), /题目变化|0\/1/);
  await page.locator('.spot-head .open').click();
  const table = page.getByRole('table', { name: '题目明细' });
  await table.waitFor();
  assert.doesNotMatch(await table.innerText(), /用户可见/);
  await page.getByPlaceholder('搜索题名、编号或配对 ID').fill('ticket-number');
  assert.equal(await table.locator('tbody tr').count(), 2);
  await table.getByText('first', { exact: true }).first().click();
  const drawer = page.locator('[data-slot=sheet-content]');
  await drawer.getByRole('button', { name: '看配对题' }).click();
  await page.waitForURL(/second\?q=ticket-number/);
  await page.goto(root + '/#/sets/tickets/third');
  await drawer.getByText('第 3 题', { exact: true }).waitFor();
  assert.doesNotMatch(await drawer.innerText(), /看配对题|配对 ID/);
  await drawer.getByRole('button', { name: '关闭' }).click();
  await drawer.waitFor({ state: 'hidden' });
  await page.getByText(/1 对题/).waitFor();
  await page.goto(root + '/guide.html#pairs');
  const sample = (await page.locator('#pair-sample').innerText()).trim().split('\n').map(s => JSON.parse(s));
  assert.equal(install(home, { ...set, id: 'guide-pair', cases: sample }).pairs, 1);
  // Mix the two kinds. The landing page counts changes across the entire
  // set, so the initial matrix and the filtered rows must agree with it.
  const mixed = dataset({ ...set, id: 'mixed', cases: [sample[0], example] });
  const both = [];
  for (const pass of [true, false]) {
    const slot = reserve(home);
    const run = initialize(slot, mixed, { name: 'mixed', target: { commit: 'test' } });
    both.push(run.id);
    for (const i of [0, 1]) record(slot.dir, run, i, 1, { pass, errors: [] });
    finish(slot.dir, run, 'completed');
  }
  await page.goto(root + '/#/?set=mixed');
  await metrics.getByRole('link', { name: /退步\s*2/ }).click();
  await page.waitForURL(root + '/#/compare/' + both.join('/') + '?filter=regressed');
  await table.waitFor();
  assert.equal(await page.locator('.case-cell.regressed').count(), 2);
  assert.equal(await table.locator('tbody tr').count(), 2);
  const kinds = page.getByRole('tablist', { name: '图表题型' });
  await kinds.getByRole('tab', { name: '下一步' }).click();
  assert.equal(await page.locator('.case-cell.regressed').count(), 1);
  assert.equal(await table.locator('tbody tr').count(), 1);
  await kinds.getByRole('tab', { name: '全部' }).click();
  assert.equal(await table.locator('tbody tr').count(), 2);
  await kinds.getByRole('tab', { name: '完整对话' }).click();
  await page.getByRole('button', { name: '工单 · 1 题' }).click();
  await page.getByText('没有符合筛选的题目').waitFor();
  assert.match(await page.getByRole('combobox', { name: '按题型筛选' }).innerText(), /完整对话/);
  await kinds.getByRole('tab', { name: '全部' }).click();
  assert.equal(await table.locator('tbody tr').count(), 1);
  assert.deepEqual(errors, []);
});

test('deleting experiments confirms scope, keeps the comparison partner and clears stale selections', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-delete-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const a = fixture(home);
  const b = fixture(home, a);
  const other = [fixture(home), fixture(home), fixture(home)];
  const live = initialize(reserve(home), builtin, { name: '进行中', target: { commit: 'abcd' } });
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 850 } });
  page.setDefaultTimeout(7000);
  const posts = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(r.postDataJSON().map(v => v.id)); });
  const button = name => page.getByRole('button', { name, exact: true });
  const pick = id => page.getByRole('checkbox', { name: '选择 ' + id });
  const modal = page.getByRole('dialog');
  await page.goto(root + '/#/?pair=' + b + '&q=R0');
  await button('删除 ' + a).waitFor();
  assert(await button('删除 ' + live.id).isDisabled());
  await pick(a).click();
  await pick(b).click();
  assert(await button('对照').isEnabled());
  await button('删除 ' + a).click();
  assert.match(await modal.innerText(), new RegExp(b + ' 使用了所选基线'));
  await button('取消').click();
  assert.deepEqual(posts, []);
  await button('删除 ' + a).click();
  await button('永久删除').click();
  await page.waitForURL(root + '/#/?q=R0');
  await modal.waitFor({ state: 'hidden' });
  await button('删除 ' + a).waitFor({ state: 'detached' });
  assert(await button('对照 1/2').isDisabled());
  assert(await pick(b).isChecked());
  await page.getByRole('link', { name: '打开 ' + b }).click();
  await button('删除 ' + b).waitFor();
  assert.equal(await page.getByText('与 ' + a + ' 对照').count(), 0);
  await button('删除 ' + b).click();
  await button('永久删除').click();
  await page.waitForURL(root + '/#/');
  for (const id of [...other, live.id]) await pick(id).click();
  assert(await button('删除所选 (4)').isDisabled());
  await pick(live.id).click();
  assert(await button('对照').isDisabled());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1120);
  await button('删除所选 (3)').click();
  await button('永久删除').click();
  await modal.waitFor({ state: 'hidden' });
  await button('删除 ' + other[0]).waitFor({ state: 'detached' });
  assert.deepEqual(posts, [[a], [b], other]);
  assert.equal(await page.locator('tbody tr').count(), 1);
  await page.goto(root + '/#/compare/' + a + '/' + b + '/sample-1');
  await page.getByText('实验记录 ' + a + ' 已删除或不存在。').waitFor();
  assert.equal(await page.locator('[data-slot="sheet-content"]').count(), 0);
});

test('manage installed sets, keep run snapshots and reject stale confirmations', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-set-ui-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const source = { ...builtin, id: 'practice', title: '练习题', cases: builtin.cases.slice(0, 2) };
  for (const id of ['alpha', 'beta']) install(home, { ...source, id, title: id });
  install(home, source);
  const subset = { ...source, cases: source.cases.slice(0, 1) };
  const a = fixture(home, null, subset);
  const b = fixture(home, a, subset);
  const server = createReportServer(home);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 850 } });
  page.setDefaultTimeout(8000);
  const errors = [], posts = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.method() === 'POST') posts.push([r.url(), r.postDataJSON().map(s => s.id)]); });
  const button = name => page.getByRole('button', { name, exact: true });
  const modal = page.getByRole('dialog');
  await page.goto(origin + '/#/sets');
  await button('批量管理').waitFor();
  assert.equal(await button('删除评测集 ui-sample').count(), 0);
  await button('删除评测集 practice').click();
  assert.match(await modal.innerText(), /2 条实验记录/);
  const download = page.waitForEvent('download');
  await modal.getByRole('link', { name: '下载 JSON' }).click();
  assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path())), source);
  await button('取消').click();
  assert.deepEqual(posts, []);
  await button('批量管理').click();
  assert(await button('删除所选 (0)').isDisabled());
  await page.getByRole('checkbox', { name: '选择评测集 alpha' }).click();
  assert(await button('删除所选 (1)').isEnabled());
  await button('全选可删除项').click();
  await page.getByRole('checkbox', { name: '选择评测集 practice' }).click();
  await button('删除所选 (2)').click();
  await button('永久删除').click();
  await button('删除评测集 alpha').waitFor({ state: 'detached' });
  await button('删除评测集 practice').waitFor();
  assert.deepEqual(listSets(home).map(s => s.id), [...builtins.keys(), source.id]);
  assert.deepEqual(posts, [[origin + '/api/sets/delete', ['alpha', 'beta']]]);
  await page.getByRole('link', { name: '练习题', exact: true }).click();
  await button('删除评测集').click();
  install(home, { ...source, title: '更新后的练习题' });
  await button('永久删除').click();
  await modal.getByRole('alert').waitFor();
  assert.match(await modal.innerText(), /已更新/);
  assert.equal(getSet(home, source.id).title, '更新后的练习题');
  await modal.getByRole('button', { name: '关闭', exact: true }).first().click();
  await page.getByRole('heading', { name: '更新后的练习题' }).waitFor();
  await button('删除评测集').click();
  await button('永久删除').click();
  await page.waitForURL(origin + '/#/sets');
  await page.getByText('已删除评测集 practice').waitFor();
  assert.deepEqual(listSets(home).map(s => s.id), [...builtins.keys()]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1120);
  await page.goto(origin + '/#/sets/practice/sample-0');
  await page.getByRole('link', { name: '返回评测集' }).waitFor();
  assert.equal(await modal.count(), 0);
  await page.goto(origin + '/#/');
  await page.getByRole('combobox', { name: '筛选评测集' }).click();
  await page.getByRole('option', { name: '练习题（已删除）' }).click();
  await page.getByRole('link', { name: '打开 ' + a }).click();
  const snapshot = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载当时题目' }).click();
  assert.deepEqual(JSON.parse(fs.readFileSync(await (await snapshot).path())), subset);
  assert.equal(await button('生成运行命令').count(), 0);
  await page.goto(origin + '/#/compare/' + a + '/' + b + '/sample-0');
  await modal.getByRole('link', { name: '下载当时题目' }).waitFor();
  await modal.getByRole('button', { name: '复制复审指令' }).waitFor();
  assert.equal(await button('运行命令').count(), 0);
  await page.goto(origin + '/#/sets/ui-sample');
  await page.getByRole('heading', { name: builtin.title }).waitFor();
  assert.equal(await button('删除评测集').count(), 0);
  const lines = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载 JSONL', exact: true }).click();
  const file = await lines;
  assert.equal(file.suggestedFilename(), 'ui-sample.jsonl');
  const cases = fs.readFileSync(await file.path(), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(cases, builtin.cases);
  // The command includes every matching row, independent of pagination.
  await page.goto(origin + '/#/sets/ui-sample?q=%23123');
  const matching = builtin.cases.filter(c => c.source.prs.includes(123));
  await button('生成运行命令 · ' + matching.length + ' 题').click();
  const preview = modal.locator('.commandline code');
  await preview.waitFor();
  assert.equal((await preview.innerText()).match(/--case ([^ ]+)/)[1], matching.map(c => c.id).join(','));
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await page.getByPlaceholder('搜索题名、编号或 #PR').fill('#456');
  await button('生成运行命令 · 4 题').waitFor();
  await page.getByPlaceholder('搜索题名、编号或 #PR').fill('#99999999');
  assert(await button('生成运行命令 · 0 题').isDisabled());
  await button('清除搜索').click();
  await button('生成运行命令').waitFor();
  // Reinstalling the same ID from another process must not carry permission
  // to send a different historical case to a model.
  const history = { type: 'history', reviewed: true, family: 'test', from: 1, before: 3,
    evidence: [{ id: 2 }], limits: ['fixture'] };
  const updated = { ...source, cases: [{ ...source.cases[0], source: history }] };
  install(home, updated);
  await page.goto(origin + '/#/sets/practice');
  await button('生成运行命令').click();
  await modal.getByRole('tab', { name: '使用方舟实测' }).click();
  const consent = modal.getByRole('checkbox', { name: '允许历史改写题' });
  await consent.click();
  await modal.locator('.commandline code').waitFor();
  assert.match(await modal.innerText(), /--allow-history/);
  install(home, { ...updated, title: '替换后的题集' });
  await page.getByRole('heading', { name: '替换后的题集', includeHidden: true }).waitFor({ state: 'attached' });
  await consent.waitFor();
  assert.equal(await consent.isChecked(), false);
  assert.equal(await modal.locator('.commandline').count(), 0);
  assert.deepEqual(errors, []);
});
