// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataset } from './dataset.mjs';

// A line is always one complete case. Set metadata never occupies a case row.
export function casesJSONL(set) {
  return set.cases.map(c => JSON.stringify(c)).join('\n') + '\n';
}

function readCases(file) {
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) throw new Error(file + ': expected at least one case');
  return lines.map((line, i) => {
    try {
      if (!line.trim()) throw new Error('Empty line');
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`${file}:${i + 1}: ${error.message}`);
    }
  });
}

// Load the same {version, id, title, cases} for installation or distribution.
// The caller runs dataset() once over the whole set, including cross-case checks.
export function readDatasetSource(file, { id, title } = {}) {
  let raw;
  if (fs.statSync(file).isDirectory()) {
    const manifest = JSON.parse(fs.readFileSync(path.join(file, 'manifest.json'), 'utf8'));
    if (Object.hasOwn(manifest, 'cases')) throw new Error('Put cases in cases.jsonl, not manifest.json');
    raw = { ...manifest, cases: readCases(path.join(file, 'cases.jsonl')) };
  } else if (/\.jsonl$/i.test(file)) {
    const name = id ?? path.parse(file).name;
    raw = { version: 1, id: name, title: name, cases: readCases(file) };
  } else {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (id !== undefined) raw.id = id;
  if (title !== undefined) raw.title = title;
  return raw;
}

export function loadBuiltins(root) {
  const sets = new Map();
  if (!fs.existsSync(root)) return sets;
  const entries = fs.readdirSync(root, { withFileTypes: true });
  entries.sort((a, b) => Number(b.name === 'router-default') - Number(a.name === 'router-default'));
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(root, entry.name);
    const set = dataset(readDatasetSource(dir));
    if (set.id !== entry.name) throw new Error(dir + ': manifest id must match the directory name');
    sets.set(set.id, set);
  }
  return sets;
}

export const builtins = loadBuiltins(fileURLToPath(new URL('../datasets/', import.meta.url)));
