// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const web = path.join(import.meta.dirname, 'web');
const dist = path.join(web, 'dist');
const manifest = path.join(dist, 'build.json');
const required = ['main.js', 'main.css', 'theme.css'];

function fingerprint(files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(file).update('\0').update(fs.readFileSync(path.join(web, file)));
  return hash.digest('hex');
}

function inputs() {
  const src = fs.readdirSync(path.join(web, 'src'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(web, path.join(entry.parentPath, entry.name))).sort();
  return {
    dependencies: fingerprint(['package-lock.json', 'package.json']),
    sources: fingerprint(['../metrics.mjs', '../usage.mjs', '../tags.mjs', 'tsconfig.json', ...src]),
  };
}

function complete(files) {
  return Array.isArray(files) && required.every(file => files.includes(file))
    && files.every(file => fs.statSync(path.join(dist, file), { throwIfNoEntry: false })?.size > 0);
}

// Keep only the output names, including lazy chunks and fonts. The full
// esbuild metadata contains the source tree and is unnecessary at runtime.
function recordBuild() {
  const meta = path.join(dist, '.outputs.json');
  const { outputs } = JSON.parse(fs.readFileSync(meta, 'utf8'));
  const files = ['theme.css', ...Object.keys(outputs).map(file => path.basename(file))];
  if (!complete(files)) throw new Error('Incomplete OVSA Bench frontend build');
  fs.rmSync(meta);
  fs.writeFileSync(manifest, JSON.stringify({ ...inputs(), files }) + '\n');
}

function npm(...args) {
  const bin = path.dirname(process.execPath);
  const script = path.resolve(bin, process.platform === 'win32' ? '.' : '../lib', 'node_modules/npm/bin/npm-cli.js');
  const bundled = fs.existsSync(script);
  execFileSync(bundled ? process.execPath : 'npm', bundled ? [script, ...args] : args, {
    cwd: web, stdio: ['ignore', 2, 2], env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
  });
}

export function prepareWeb() {
  const installed = ['release.json', 'windows-preview.json'].some(name => fs.existsSync(path.resolve(web, '../../..', name)));
  const built = fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const ready = complete(built?.files);
  // An installed release is immutable. In particular, never run npm on a user's
  // machine to repair a damaged package, or require a network for viewing it.
  if (installed) {
    if (!ready) throw new Error('OVSA Bench assets are missing. Reinstall this release.');
    return;
  }
  const current = inputs();
  const sameDeps = current.dependencies === built?.dependencies;
  if (ready && sameDeps && current.sources === built.sources) return;
  if (!sameDeps || !fs.existsSync(path.join(web, 'node_modules/.package-lock.json'))) {
    npm('ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund');
  }
  npm('run', 'build');
}

if (import.meta.main) {
  if (process.argv[2] === '--record') recordBuild();
  else prepareWeb();
}
