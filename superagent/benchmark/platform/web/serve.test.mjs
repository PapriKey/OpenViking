// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// Also runs inside extracted releases, with no frontend dependencies installed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../../..');
const cli = path.join(root, 'packages/cli/bin/ov-superagent.mjs');

test('ovsa bench serves the UI and accepts the downloadable example without a configured instance', { timeout: 120_000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bench smoke '));
  const installed = ['release.json', 'windows-preview.json'].some(name => fs.existsSync(path.join(root, name)));
  if (installed) {
    assert(!fs.existsSync(path.join(import.meta.dirname, 'node_modules')));
    assert(fs.existsSync(path.join(import.meta.dirname, 'dist/build.json')));
  }
  const server = spawn(process.execPath, [cli, 'bench', '--port', '0', '--json'], {
    cwd: home, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, OVSA_BENCH_HOME: home, OV_SUPERAGENT_HOME: home },
  });
  t.after(async () => {
    if (server.kill()) await once(server, 'close');
    fs.rmSync(home, { recursive: true, force: true });
  });
  const lines = createInterface({ input: server.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  assert(value, 'Bench exited without reporting its address');
  const { url } = JSON.parse(value);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const data = await (await fetch(url + '/api/index')).json();
  assert(data.sets.every(s => s.builtin));
  assert.deepEqual(data.runs, []);
  const template = await (await fetch(url + '/starter.json')).json();
  const file = path.join(home, 'sample.json');
  fs.writeFileSync(file, JSON.stringify(template));
  execFileSync(process.execPath, [cli, 'bench', 'add', file, '--id', 'smoke', '--json'], {
    cwd: home, env: { ...process.env, OVSA_BENCH_HOME: home, OV_SUPERAGENT_HOME: home },
  });
  const added = (await (await fetch(url + '/api/index')).json()).sets.find(s => s.id === 'smoke');
  assert.equal(added.count, template.cases.length);
  assert.equal(added.builtin, false);
  assert.match(added.revision, /^[a-f0-9]{64}$/);
  const cases = await (await fetch(url + '/api/sets/smoke/cases.jsonl')).text();
  assert.deepEqual(cases.trimEnd().split('\n').map(line => JSON.parse(line).id), template.cases.map(c => c.id));
  const examples = await (await fetch(url + '/history.jsonl')).text();
  assert.deepEqual(examples.trimEnd().split('\n').map(line => JSON.parse(line).kind), ['conversation', 'decision']);
  assert.equal((await fetch(url + '/recipe.json')).status, 404);
  const index = await (await fetch(url)).text();
  assert.match(index, /data-cli="ovsa bench"/);
  const { files } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'dist/build.json')));
  const assets = files.filter(name => !name.endsWith('.txt')).map(name => '/dist/' + name);
  for (const resource of ['/guide.html', '/review.html', '/starter.json', '/superagent.svg', ...assets]) {
    const response = await fetch(url + resource);
    assert.equal(response.status, 200, resource);
    assert((await response.arrayBuffer()).byteLength > 0, resource);
  }
});
