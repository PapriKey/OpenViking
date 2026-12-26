// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Build in the exported tree, so --ref also selects the exact UI and its lockfile.
export function stageBench(root, node = process.execPath) {
  const platform = path.join(root, 'benchmark', 'platform');
  if (!fs.existsSync(path.join(root, 'benchmark', 'ovsa-bench.mjs'))) return; // Older refs.
  execFileSync(node, [path.join(platform, 'frontend.mjs')], { cwd: root, stdio: 'inherit' });
  fs.rmSync(path.join(platform, 'web', 'node_modules'), { recursive: true, force: true });
}
