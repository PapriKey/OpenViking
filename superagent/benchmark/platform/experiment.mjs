// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest, hash } from './dataset.mjs';
import { matchesTags, tagSelection } from './tags.mjs';
import { choose } from './decision.mjs';
import { trialCosts } from './usage.mjs';
import { profileFor, publishedCall, taskActions } from '../message-decision-e2e/router/tools.mjs';
import { snapshot, router, targetRoot } from './target.mjs';
import { getSet, reserve, initialize, now, record, getRun, save, finish, read, write } from './storage.mjs';

export function select(home, setId, opts) {
  const set = getSet(home, setId);
  const ids = opts.case === undefined ? null : new Set(opts.case.split(','));
  const tags = tagSelection(opts.tag);
  const pool = ids ? set.cases.filter(c => ids.has(c.id)) : set.cases;
  const cases = pool.filter(c => (opts.split === undefined || c.split === opts.split) && matchesTags(c.tags, tags, opts['all-tags']));
  if (!cases.length || (ids && pool.length !== ids.size)) throw new Error('Unknown case or empty selection');
  return { ...set, cases };
}

export function prepareRun(home, setId, mode, opts, env = process.env) {
  const set = select(home, setId, opts);
  if (opts.tools !== undefined && !['split', 'compact'].includes(opts.tools)) throw new Error('Use --tools split or --tools compact');
  const repeat = Number(opts.repeat ?? 1);
  if (!Number.isSafeInteger(repeat) || repeat < 1) throw new Error('Use a positive integer for --repeat');
  const model = mode === 'model' ? env.ARK_EP : undefined;
  if (mode === 'model') {
    if (!opts.ark || !/^ep-[a-zA-Z0-9-]+$/.test(model ?? '') || !env.ARK_API_KEY?.trim()) {
      throw new Error('Live runs require --ark, ARK_EP and ARK_API_KEY. Use check to validate fixtures without a model.');
    }
    if (!opts['allow-history'] && set.cases.some((c) => c.source.type === 'history')) {
      throw new Error('Review the transformed inputs before using --allow-history.');
    }
  } else if (opts.ark) throw new Error('check does not take --ark');
  if (opts.compare) {
    const a = getRun(home, opts.compare);
    if ((a.mode === 'check') !== (mode === 'check')) throw new Error('Cannot compare a fixture check to model results');
  }
  const { temp, info } = snapshot(targetRoot(opts.target));
  try {
    const slot = reserve(home);
    const run = initialize(slot, set, {
      name: opts.name ?? set.title, repeat, target: info, mode, model, baseline: opts.compare, toolLayout: opts.tools,
    });
    return { ...slot, temp, run };
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }
}

// The parent may exit as soon as the child starts. Send the key via stdin,
// never through a URL, process arguments, a manifest or the test daemon.
export async function launch(home, setId, mode, opts) {
  const { run, id, dir, temp } = prepareRun(home, setId, mode, opts);
  const env = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE', 'LANG', 'TZ',
    'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'NO_PROXY'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  // Fixture CLIs use /usr/bin/env node. Use the runner's Node even on a
  // machine with no system Node, or with an older one earlier on PATH.
  env.PATH = [path.dirname(process.execPath), env.PATH].filter(Boolean).join(path.delimiter);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url)), dir, temp], {
    env, cwd: temp, windowsHide: true, detached: !opts.wait, stdio: ['pipe', 'ignore', 'ignore'],
  });
  const done = new Promise((resolve) => child.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.stdin.once('error', reject);
      child.once('spawn', () => {
        run.pid = child.pid;
        save(dir, run);
        child.stdin.end(mode === 'model' ? process.env.ARK_API_KEY : '', resolve);
      });
    });
  } catch (err) {
    finish(dir, run, 'failed', String(err.code ?? 'Cannot start worker'));
    fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }
  if (opts.wait) await done;
  else child.unref();
  return getRun(home, id);
}

function safeError(err) {
  return String(err?.message ?? err).split('\n')[0].replace(/(ark-|Bearer\s+)[^\s"']+/gi, '[redacted]').slice(0, 320);
}

export async function runExperiment(dir, temp, key, send) {
  const run = read(path.join(dir, 'run.json'));
  const set = read(path.join(dir, 'set.json'));
  const load = (name) => import(pathToFileURL(path.join(temp, router, name + '.mjs')));
  run.state = 'running';
  run.pid = process.pid;
  run.startedAt = now();
  save(dir, run);
  try {
    const { execute } = await load('execute');
    const { arkActor, requestBody, settings } = await load('actor');
    if (run.mode === 'model') run.settings = settings;
    // Resolve one target profile for all trials, before any paid request.
    const { openWorld, validateRouterCall } = await load('world');
    let profile;
    if (set.cases.some(c => c.kind === 'conversation' || c.input.profile === 'router')) {
      const extra = [...new Set(set.cases.flatMap(c => c.input?.extraTools ?? []))];
      const world = await openWorld({}, extra, run.toolLayout);
      try { profile = await world.profile(); } finally { await world.close(); }
      for (const c of set.cases) {
        if (c.input?.profile !== 'router') continue;
        try {
          validateRouterCall(profileFor(profile, c.input).tools, publishedCall(c.reference, profile.split));
        } catch (error) {
          throw new Error('Invalid Router reference for ' + c.id + ': ' + error.message);
        }
      }
      run.prompt = hash(profile.system);
      run.target.router = {
        tools: profile.tools.map(t => t.name), taskActions, layout: profile.split ? 'split' : 'compact',
        schema: digest(profile.tools),
      };
    }
    for (let trial = 1; trial <= run.repeat; trial++) {
      for (const [i, spec] of set.cases.entries()) {
        run.current = { trial, id: spec.id, startedAt: now() };
        save(dir, run);
        const start = performance.now();
        const requests = [];
        const invoke = run.mode === 'model' ? arkActor({ model: run.model, key, send }) : null;
        const actor = !invoke ? null : async (prompt) => {
          const { input: [system, ...history], tools } = requestBody(prompt, run.model);
          const context = digest({ system, tools });
          const filename = path.join(dir, context + '.context.json');
          if (!fs.existsSync(filename)) write(filename, { system, tools });
          const request = { context, history };
          requests.push(request);
          const sent = performance.now();
          try {
            request.response = await invoke(prompt);
            return request.response;
          } catch (error) {
            // A failed request still took time. Do not invent a response
            // or a zero usage reading for it.
            request.ms = Math.round(performance.now() - sent);
            throw error;
          }
        };
        let data;
        try {
          const selected = profile && profileFor(profile, spec.input);
          data = spec.kind === 'decision'
            ? await choose(spec, actor, selected, validateRouterCall)
            : await execute(spec, actor, selected);
        } catch (err) {
          data = { id: spec.id, error: safeError(err) };
        }
        if (requests.length) data.requests = requests;
        const ms = Math.round(performance.now() - start);
        record(dir, run, i, trial, data, { ms, ...(invoke ? trialCosts(data) : { calls: 0, tokens: null }) });
        if (/^Ark HTTP (401|403|404)$/.test(data.error)) throw new Error(data.error);
      }
    }
    finish(dir, run, run.totals.errors ? 'partial' : 'completed');
  } catch (err) {
    finish(dir, run, 'failed', safeError(err));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return run;
}
