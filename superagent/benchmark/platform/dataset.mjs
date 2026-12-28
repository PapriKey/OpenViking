// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { createHash } from 'node:crypto';
import { routerTools, taskActions } from '../message-decision-e2e/router/tools.mjs';
import { nextAction } from './decision.mjs';
import { normalizeTags } from './tags.mjs';

export const slug = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(s);
export const hash = (value) => createHash('sha256').update(value).digest('hex');

function ordered(v) {
  if (Array.isArray(v)) return v.map(ordered);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordered(v[k])]));
  return v;
}

export const digest = (data) => hash(JSON.stringify(ordered(data)));
const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
const text = (s) => typeof s === 'string' && s.trim().length > 0;
const list = (v) => Array.isArray(v) && v.length > 0;
const names = (v) => list(v) && v.every(text);
const validKey = (k) => slug(k) && !Object.hasOwn(Object.prototype, k);

function ensure(ok, issue) {
  if (!ok) throw new Error(issue);
}

function fields(value, allowed) {
  ensure(record(value), 'Expected an object');
  for (const key of Object.keys(value)) ensure(allowed.includes(key), 'Unknown field: ' + key);
}

function validateConversation(c) {
  ensure(['thread', 'group', 'p2p'].includes(c.channel) && list(c.turns) && c.turns.some((t) => !t.fixed),
    'Require channel and at least one non-fixed turn');
  const seen = new Set();
  const jobs = new Map();
  function message(line) {
    fields(line, ['key', 'text', 'author', 'where', 'owner', 'mention', 'external']);
    if (line.external !== undefined) ensure(c.channel !== 'p2p' && typeof line.external === 'boolean',
      'external requires a group message and a boolean');
    if (line.mention !== undefined) ensure(c.channel !== 'p2p' && text(line.mention), 'A mention needs a group and a display name');
    ensure(line.owner === undefined || typeof line.owner === 'boolean', 'owner must be boolean');
    line.where ??= 'here';
    line.author ??= '用户';
    ensure(validKey(line.key) && !seen.has(line.key) && text(line.text) && text(line.author), 'Missing or duplicate message key/text');
    ensure(['here', 'chat', 'thread', 'main'].includes(line.where), 'Unknown message location');
    seen.add(line.key);
  }
  for (const t of c.turns) {
    fields(t, ['fixed', 'messages', 'report', 'during', 'expect', 'job']);
    const job = t.job ?? (jobs.size === 1 ? jobs.keys().next().value : undefined);
    if (t.job !== undefined) ensure(jobs.has(t.job) && (t.report || ['route', 'stop'].includes(t.expect?.task)),
      'job must name an earlier task for a report, route or stop');
    const task = jobs.get(job);
    ensure(t.fixed === undefined || typeof t.fixed === 'boolean', 'fixed must be boolean');
    ensure(t.report === undefined ? list(t.messages) : record(t.report) && t.messages === undefined,
      'Each turn requires messages or a report');
    if (t.report) {
      fields(t.report, ['state', 'summary', 'draft', 'question']);
      ensure(task === 'active' && ['done', 'failed', 'blocked', 'needs_user'].includes(t.report.state) && text(t.report.summary), 'Invalid Worker report or missing job');
      jobs.set(job, 'reported');
    } else t.messages.forEach(message);
    const e = t.expect;
    fields(e, ['task', 'tool', 'target', 'fence', 'covers', 'body', 'exclude', 'report', 'exact', 'follows', 'allowQuote']);
    const delivery = ['reply_message', 'send_message'].includes(e.tool);
    const assignment = e.task === 'create' || e.task === 'route';
    if (t.during) {
      ensure(!t.fixed && !e.task && (t.messages || text(t.report?.draft)),
        'A late input requires a scored reply or a report with a draft');
      message(t.during);
    }
    if (e.task !== undefined) {
      ensure(taskActions.includes(e.task) && !t.report, 'Expected a task action on a message');
      if (e.task === 'create') ensure(!jobs.has(e.target), 'Duplicate task origin');
      if (e.task === 'route') ensure(task === 'active' || task === 'reported', 'Route to an existing task');
      if (e.task === 'stop') ensure(task === 'active', 'Stop requires an active task');
      jobs.set(e.task === 'create' ? e.target : job, e.task === 'stop' ? 'stopped' : 'active');
    }
    if (e.follows !== undefined) ensure(e.task === 'create' &&
      (e.follows === null || (e.target !== e.follows && jobs.has(e.follows))), 'Invalid parent task');
    if (assignment) ensure(e.tool === undefined, 'Task creation and routing already handle the message');
    else ensure(delivery || e.tool === 'stay_silent', 'Choose reply_message, send_message or stay_silent to handle the message');
    ensure([e.exact, e.report].every((v) => v === undefined || typeof v === 'boolean'), 'exact and report must be booleans');
    if (t.report) e.report ??= true;
    ensure(!!e.report === !!t.report, 'Incorrect report step');
    if (e.tool !== 'stay_silent') ensure(seen.has(e.target), 'Invalid or future target');
    if (assignment) ensure(!e.fence && (e.covers === undefined || e.covers[0] === e.target), 'The first assigned message is the target');
    else e.covers ??= [e.target];
    if (e.covers !== undefined) ensure(names(e.covers) && new Set(e.covers).size === e.covers.length &&
      e.covers.every((k) => seen.has(k)), 'Invalid or future covers');
    if (delivery) {
      e.fence ??= e.target;
      ensure(seen.has(e.fence) && names([e.body].flat()), 'Invalid fence or missing answer facts');
      ensure(!e.exact || text(e.body), 'exact requires a string body');
      ensure(!e.exclude || names(e.exclude), 'exclude must be a list of strings');
    }
    if (e.allowQuote !== undefined) ensure(typeof e.allowQuote === 'boolean' && e.tool === 'send_message' &&
      c.channel !== 'thread', 'Only a direct chat or group message may allow a quote');
    if (!delivery) ensure(!e.exclude && e.body === undefined && !e.exact, 'Only deliveries have content checks');
  }
}

function validateDecision(c) {
  const { input, reference, expect } = c;
  const router = input.profile === 'router';
  fields(input, router ? ['history', 'profile', 'extraTools'] : ['history', 'tools', 'system']);
  ensure(list(input.history) && (router || (list(input.tools) && text(input.system))), 'Require system, tools and history');
  const tools = new Set(router ? routerTools : []);
  if (input.extraTools !== undefined) {
    ensure(Array.isArray(input.extraTools), 'extraTools must be a list of Router tool names');
    for (const name of input.extraTools) {
      ensure(slug(name) && !tools.has(name), 'Invalid or duplicate Router tool name');
      tools.add(name);
    }
  }
  for (const tool of input.tools ?? []) {
    fields(tool, ['type', 'name', 'description', 'parameters', 'strict']);
    ensure(tool.type === 'function' && slug(tool.name) && !tools.has(tool.name) &&
      tool.parameters?.type === 'object', 'Invalid or duplicate tool definition');
    tools.add(tool.name);
  }
  const open = new Set();
  const used = new Set();
  for (const row of input.history) {
    if (row.type === 'function_call') {
      fields(row, ['type', 'name', 'call_id', 'arguments']);
      ensure(slug(row.name) && text(row.call_id) && !used.has(row.call_id) && text(row.arguments), 'Invalid history call');
      used.add(row.call_id);
      open.add(row.call_id);
    } else if (row.type === 'function_call_output') {
      fields(row, ['type', 'call_id', 'output']);
      ensure(open.delete(row.call_id) && text(row.output), 'Unpaired historical tool result');
    } else {
      fields(row, ['role', 'content']);
      ensure(['user', 'assistant'].includes(row.role) && text(row.content), 'Expected a visible history message');
    }
  }
  ensure(!open.size, 'Incomplete historical tool call');
  fields(expect, ['anyOf', 'originalError']);
  ensure(list(expect.anyOf), 'Expected allowed next actions');
  for (const rule of [...expect.anyOf, expect.originalError].filter(Boolean)) {
    fields(rule, ['tool', 'args', 'contains', 'excludes', 'absent', 'present', 'exact']);
    ensure(rule.exact === undefined || typeof rule.exact === 'boolean', 'exact must be boolean');
    ensure(tools.has(rule.tool) && record(rule.args ?? {}) && (!rule.exact || record(rule.args)), 'Invalid action rule');
    if (router && rule.tool === 'task') {
      ensure(taskActions.includes(rule.args?.action), 'A Router task rule needs args.action: create, route or stop');
    }
    for (const value of [rule.contains, rule.excludes]) {
      if (value !== undefined) ensure(record(value) && Object.values(value).every(names), 'Use lists of required/forbidden facts');
    }
    if (rule.absent) ensure(names(rule.absent), 'Expected a list of absent arguments');
    if (rule.present !== undefined) ensure(names(rule.present) && rule.present.every(k => !rule.absent?.includes(k)),
      'Expected a list of required arguments distinct from absent arguments');
  }
  ensure(record(reference?.input) && nextAction(expect, reference, router ? input.history : undefined).pass, 'A valid reference action is required for check');
}

function prepare(raw) {
  ensure(raw.format !== 'ovsa.task-material.v1',
    'This is Task History material. Write and review cases with grading expectations first. See /guide.html#source');
  const c = structuredClone(raw);
  c.kind ??= 'conversation';
  ensure(['conversation', 'decision'].includes(c.kind) && validKey(c.id), 'Invalid case ID or kind');
  const common = ['id', 'title', 'split', 'group', 'tags', 'kind', 'source', 'grader', 'pair_id'];
  fields(c, common.concat(c.kind === 'conversation' ? ['channel', 'turns'] : ['input', 'expect', 'reference']));
  c.title ??= c.id;
  c.split ??= 'dev';
  c.group ??= 'custom';
  if (c.tags !== undefined) c.tags = normalizeTags(c.tags);
  c.source ??= { type: 'synthetic' };
  ensure(text(c.title) && slug(c.split) && slug(c.group), 'Invalid case title, split or group');
  ensure(['synthetic', 'history'].includes(c.source.type), 'Unknown source');
  if (c.source.type === 'history') {
    const { family, seq, from, before, reviewed, evidence, limits } = c.source;
    ensure(slug(family) && reviewed === true && names(limits), 'History requires reviewed, family and limitations');
    // A whole conversation can be reconstructed even if no tool was ever
    // called. Do not invent an activity boundary for such a case.
    if (c.kind === 'conversation' && from === undefined && before === undefined && evidence === undefined) {
      ensure(Number.isSafeInteger(seq) && seq > 0, 'Identify the source conversation by message sequence');
    } else {
      ensure(Number.isSafeInteger(from) && from > 0 && Number.isSafeInteger(before) && from < before && list(evidence),
        'History requires from, before and evidence for a decision window');
      ensure(evidence.every((e) => Number.isSafeInteger(e?.id) && e.id >= from && e.id < before), 'Evidence outside the selected interval');
    }
  }
  const grader = c.kind === 'conversation' ? 'router.v1' : 'next-action.v1';
  ensure(!c.grader || c.grader === grader, 'Unsupported grader');
  c.grader = grader;
  if (c.kind === 'conversation') validateConversation(c);
  else validateDecision(c);
  return c;
}

export function dataset(raw) {
  fields(raw, ['version', 'id', 'title', 'cases', 'order']);
  if (raw.order !== undefined) ensure(Number.isSafeInteger(raw.order), 'Expected an integer dataset order');
  ensure(raw.version === 1 && slug(raw.id) && text(raw.title) && list(raw.cases), 'Expected {version:1,id,title,cases:[...]}');
  const ids = new Set();
  const families = new Map();
  const pairs = new Map();
  const prepared = raw.cases.map((input, index) => {
    try {
      ensure(record(input), 'Expected a case object');
      const c = prepare(input);
      ensure(!ids.has(c.id), 'Duplicate case ID');
      ids.add(c.id);
      // A filtered JSONL export may contain just one side. It is still a
      // runnable case, but cannot contribute to the pair score on its own.
      if (c.pair_id !== undefined) {
        ensure(slug(c.pair_id), 'Invalid pair_id');
        const pair = pairs.get(c.pair_id) ?? [];
        ensure(pair.length < 2, 'At most two cases may share pair_id ' + c.pair_id);
        ensure(!pair.length || pair[0].split === c.split, 'One pair_id cannot span splits');
        pair.push(c);
        pairs.set(c.pair_id, pair);
      }
      if (c.source.family) {
        const previous = families.get(c.source.family);
        ensure(!previous || previous === c.split, 'One source family cannot span splits');
        families.set(c.source.family, c.split);
      }
      return c;
    } catch (err) {
      throw new Error(`Case ${index + 1} (${input?.id ?? 'missing id'}): ${err.message}`);
    }
  });
  return { ...raw, cases: prepared };
}

// Pair membership affects the additional pair metric, not the individual
// test. Source family still seeds the simulated message and user IDs.
export function caseKey(c) {
  const { title, group, split, source, pair_id, tags, ...body } = c;
  return digest({ ...body, source: source.type, family: source.family });
}
