// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { runExperiment } from './experiment.mjs';

const [, , dir, temp] = process.argv;
let key = '';
process.stdin.setEncoding('utf8');
for await (const s of process.stdin) key += s;
const run = await runExperiment(dir, temp, key);
process.exitCode = run.state === 'completed' ? 0 : 1;
