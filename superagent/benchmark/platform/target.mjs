// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest, hash } from './dataset.mjs';
import { mkdir } from './storage.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const router = 'benchmark/message-decision-e2e/router';
const inputPaths = ['package.json', 'managed-dsh.cjs', 'deployment-config.cjs', 'dsh-versions.json',
  'packages/daemon/package.json', 'packages/daemon/src', 'packages/daemon/agent', 'packages/daemon/assets'];
const fixturePaths = ['packages/daemon/test/mock-env.mjs', ...['execute', 'world', 'score', 'actor', 'tools', 'facts'].map((s) => router + '/' + s + '.mjs')];

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

export function targetRoot(value) {
  const find = (base) => {
    const repo = git(base, 'rev-parse', '--show-toplevel');
    const dir = path.join(repo, 'superagent');
    if (!fs.existsSync(path.join(dir, 'packages/daemon/src/daemon.mjs'))) throw new Error('No OVSA Daemon under ' + dir);
    return dir;
  };
  if (value) return find(path.resolve(value));
  try { return find(process.cwd()); } catch { return find(root); }
}

// Take the tested sources from the chosen checkout (including uncommitted
// edits). The harness, grading code and installed dependencies stay fixed.
// Nothing in a live checkout is patched, built or executed in place.
export function snapshot(source) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovsa-bench-'));
  const files = [];
  function copy(from, name) {
    const original = path.join(from, name);
    if (!fs.lstatSync(original).isFile()) throw new Error('Not a regular source file: ' + name);
    const buf = fs.readFileSync(original);
    const dest = path.join(temp, name);
    mkdir(path.dirname(dest));
    fs.writeFileSync(dest, buf, { mode: fs.statSync(original).mode });
    return [name, hash(buf)];
  }
  try {
    const names = git(source, 'ls-files', '-z', '-co', '--exclude-standard', '--', ...inputPaths).split('\0');
    for (const name of [...new Set(names)].sort()) {
      if (!name || !fs.existsSync(path.join(source, name)) || /(^|\/)\.env(\.|$)/.test(name)) continue;
      files.push(copy(source, name));
    }
    const harness = fixturePaths.map((name) => copy(root, name));
    const deps = path.join(root, 'node_modules');
    if (!fs.existsSync(deps)) throw new Error('Run npm ci in ' + root);
    fs.symlinkSync(deps, path.join(temp, 'node_modules'), 'junction');
    const changes = git(source, 'status', '--short', '--untracked-files=all', '--', ...inputPaths).split('\n').filter(Boolean);
    return { temp, info: {
      checkout: path.basename(path.dirname(source)), branch: git(source, 'branch', '--show-current'),
      commit: git(source, 'rev-parse', 'HEAD'), changes, hash: digest(files), harness: digest(harness),
      lock: hash(fs.readFileSync(path.join(root, 'package-lock.json'))), node: process.version,
    } };
  } catch (e) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw e;
  }
}
