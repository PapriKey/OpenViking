#!/usr/bin/env node
// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { digest } from './platform/dataset.mjs';
import { casesJSONL, readDatasetSource } from './platform/dataset-files.mjs';
import { select, launch } from './platform/experiment.mjs';
import { compare } from './platform/metrics.mjs';
import { filterRuns } from './platform/tags.mjs';
import { exportReview } from './platform/review.mjs';
import { createReportServer } from './platform/server.mjs';
import { defaultHome, deleteRuns, deleteSets, detail, getRun, runWithCosts, getSet, install, listRuns, listSets, mkdir, overview, runDir } from './platform/storage.mjs';

const help = (cli) => `OVSA Bench  ·  ${cli} <command> [--json]
  ovsa bench [--port 3950] [--no-open]               Start the local report server and open a browser
  serve [--port 3950]                                Browse and manage local reports on 127.0.0.1
  list                                               Show datasets and experiments
  show SET [--case ID,...] [--split NAME] [--jsonl]  Inspect a dataset or export one case per line
  add FILE_OR_DIR [--id ID] [--title TITLE]          Install JSON, JSONL or a manifest.json + cases.jsonl directory
  delete-set SET [SET ...] --confirm                 Remove installed datasets, keeping all runs and snapshots
  check SET [--case ID,...] [--repeat N] [--wait]     Validate fixtures, zero model requests
  run SET --ark [--target DIR] [--repeat N]           Fresh Ark evaluations (ARK_EP and ARK_API_KEY)
      [--name NAME] [--case ID,...] [--split NAME] [--compare RUN] [--wait] [--allow-history]
      [--tools compact|split]                         Test the same Router cases with grouped or separate tools (also for check)
  status RUN [--case ID --trial N]                    Read progress, metrics or per-trial evidence
  delete RUN [RUN ...] --confirm                      Permanently delete selected finished runs and evidence
  compare LEFT RIGHT                                 Pair same-version cases and display changes
  review RUN [RUN] [--case ID,...] [--out NEW_DIR]    Export per-trial evidence and reviewer guide, no model requests
  --tag NAME=VALUE (show, check, run, compare, review) Repeat to match any value per name and all selected names
  --all-tags                                         Require every --tag, even within the same name
  For production examples, export material from Console Task History. Author and review cases before add.
  All commands use OVSA_BENCH_HOME (default ~/.ovsa-bench). Web routes and examples: /guide.html`;

const switches = ['json', 'jsonl', 'ark', 'wait', 'help', 'allow-history', 'confirm', 'no-open', 'all-tags'];
const values = ['case', 'split', 'tools', 'target', 'repeat', 'name', 'compare', 'port', 'trial', 'out', 'id', 'title'];
const options = Object.fromEntries([...switches, ...values].map((k) => [k, { type: switches.includes(k) ? 'boolean' : 'string' }]));
options.tag = { type: 'string', multiple: true };
async function main(args, cli) {
  const { positionals, values: opts } = parseArgs({ args, options, allowPositionals: true });
  const [command = cli === 'ovsa bench' ? 'serve' : 'help', arg, second] = positionals;
  if (command === 'help' || opts.help) return console.log(help(cli));
  if (opts['all-tags'] && !opts.tag) throw new Error('--all-tags requires --tag');
  if (opts.tag && !['show', 'run', 'check', 'compare', 'review'].includes(command)) throw new Error('Unexpected --tag for ' + command);
  if (opts.jsonl && (command !== 'show' || opts.json)) throw new Error('Use show SET --jsonl without --json.');
  if (command !== 'add' && (opts.id !== undefined || opts.title !== undefined)) throw new Error('--id and --title require add');
  if (opts.confirm && command !== 'delete' && command !== 'delete-set') throw new Error('--confirm requires delete or delete-set');
  if (opts.trial !== undefined && (command !== 'status' || !opts.case)) {
    throw new Error('--trial requires status RUN --case ID');
  }
  if (command === 'run' || command === 'check') {
    const allowed = ['ark', 'wait', 'json', 'target', 'repeat', 'name', 'case', 'split', 'tag', 'all-tags', 'tools', 'compare', 'port'];
    if (command === 'run') allowed.push('allow-history');
    const unused = Object.keys(opts).find((k) => !allowed.includes(k));
    if (unused) throw new Error('Unexpected option for ' + command + ': --' + unused);
  }
  const home = defaultHome();
  const port = Number(opts.port ?? 3950);
  const ephemeral = command === 'serve' && opts.port === '0';
  if (!Number.isSafeInteger(port) || (!ephemeral && port < 1) || port > 65535 || port === 3737) {
    throw new Error('Choose a separate report port');
  }
  const base = 'http://127.0.0.1:' + port;
  const emit = (v) => console.log(JSON.stringify(v, null, opts.json ? 0 : 2));
  const summary = (run) => ({
    runId: run.id, state: run.state, report: base + '/#/runs/' + run.id,
    compare: run.baseline && fs.existsSync(runDir(home, run.baseline)) ? base + '/#/compare/' + run.baseline + '/' + run.id : undefined,
    ...overview(run),
  });
  if (command === 'serve') {
    if (arg || Object.keys(opts).some(k => !['port', 'no-open', 'json'].includes(k))) {
      throw new Error('Expected ' + cli + ' serve [--port PORT] [--json]');
    }
    delete process.env.ARK_API_KEY;
    const { prepareWeb } = await import('./platform/frontend.mjs');
    prepareWeb();
    mkdir(home);
    const server = createReportServer(home, cli);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port;
    emit({ url, home });
    if (!positionals.length && !opts.json && !opts['no-open']) {
      const { openUrl } = await import('../packages/cli/src/qr.mjs');
      openUrl(url);
    }
    return;
  }
  if (command === 'list') return emit({ sets: listSets(home), runs: listRuns(home) });
  if (command === 'delete' || command === 'delete-set') {
    if (!arg || !opts.confirm || Object.keys(opts).some(k => !['confirm', 'json'].includes(k))) {
      const usage = command === 'delete' ? 'delete RUN [RUN ...]' : 'delete-set SET [SET ...]';
      throw new Error('Use ' + usage + ' --confirm to remove the selection.');
    }
    if (command === 'delete-set') {
      const targets = positionals.slice(1).map(id => ({ id, revision: digest(getSet(home, id)) }));
      return emit(deleteSets(home, targets));
    }
    const targets = positionals.slice(1).map(id => ({ id, createdAt: getRun(home, id).createdAt }));
    return emit(deleteRuns(home, targets));
  }
  if (command === 'show') {
    if (!arg || second) throw new Error('Expected a single dataset ID');
    const set = select(home, arg, opts);
    if (opts.jsonl) process.stdout.write(casesJSONL(set));
    else emit(set);
    return;
  }
  if (command === 'add') {
    if (!arg || second || Object.keys(opts).some(k => !['id', 'title', 'json'].includes(k))) {
      throw new Error('Use add FILE_OR_DIR [--id ID] [--title TITLE] [--json]');
    }
    return emit(install(home, readDatasetSource(arg, opts)));
  }
  if (command === 'check' || command === 'run') {
    if (!arg || second) throw new Error('Expected a single dataset ID');
    const run = await launch(home, arg, command === 'check' ? 'check' : 'model', opts);
    emit(summary(run));
    if (['partial', 'failed', 'interrupted'].includes(run.state)) return 1;
    if (run.mode === 'check' && run.totals.counts.failed) return 1;
    return;
  }
  if (command === 'status') {
    if (opts.case) return emit(detail(home, arg, opts.case, Number(opts.trial ?? 1)));
    const run = runWithCosts(home, arg);
    return emit({ ...summary(run), cases: run.cases });
  }
  if (command === 'compare') {
    const pair = compare(...filterRuns([runWithCosts(home, arg), runWithCosts(home, second)], opts));
    const query = new URLSearchParams();
    for (const value of opts.tag ?? []) query.append('tag', value);
    if (opts['all-tags']) query.set('all-tags', '1');
    return emit({ compare: base + '/#/compare/' + arg + '/' + second + (query.size ? '?' + query : ''), ...pair });
  }
  if (command === 'review') {
    const unused = Object.keys(opts).find(k => !['case', 'tag', 'all-tags', 'out', 'port', 'json'].includes(k));
    if (unused) throw new Error('Unexpected option for review: --' + unused);
    return emit(exportReview(home, positionals.slice(1), opts, base));
  }
  throw new Error('Unknown command. Use ' + cli + ' help.');
}

export async function benchCommand(args, cli = 'ovsa-bench') {
  try {
    return (await main(args, cli)) ?? 0;
  } catch (error) {
    const message = error.code === 'EADDRINUSE'
      ? `Port ${error.port} is in use. Choose another port with --port.`
      : error.message.split('\n')[0];
    console.error(args.includes('--json') ? JSON.stringify({ error: message }) : message);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await benchCommand(process.argv.slice(2));
