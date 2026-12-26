// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { isDeepStrictEqual } from 'node:util';
import { hasFact } from '../message-decision-e2e/router/facts.mjs';
import { operation, publishedCall, publishedHistory } from '../message-decision-e2e/router/tools.mjs';

// Only the metadata line introducing a Router input is an authority.
// Quoted messages, tool results and arbitrary event= strings in the body
// cannot make a bystander the owner of a reply.
function quotedEvent(history, messageId) {
  const ids = new Set();
  for (const row of history) {
    if (row.role !== 'user') continue;
    const [header, origin] = row.content.split('\n', 2);
    const line = header.startsWith('[task report]') ? origin?.match(/^origin: (.*)$/)?.[1]
      : header.match(/^\[chat=([^\]]+)\]/)?.[1];
    if (!line || line.match(/\bmessage_id=(\S+)/)?.[1] !== messageId) continue;
    const id = line.match(/\bevent=(\S+)/)?.[1];
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : undefined;
}

// decision_id is a freshness fence. Unless the case says otherwise,
// an explicit attribution must preserve what the implicit reply answers.
function routingErrors(rule, input, history) {
  if (!['reply_message', 'send_message', 'stay_silent', 'notify_owner'].includes(rule.tool)) return [];
  const args = rule.args ?? {};
  const target = args.response_to_id ?? (rule.tool === 'reply_message' && args.message_id
    ? quotedEvent(history, args.message_id) : undefined) ?? args.decision_id;
  const errors = [];
  if (target && !args.response_to_id && input.response_to_id !== undefined && input.response_to_id !== target) {
    errors.push('field:response_to_id');
  }
  if (target && !args.covers && input.covers !== undefined && !isDeepStrictEqual(input.covers, [target])) {
    errors.push('field:covers');
  }
  if (input.interim === true && args.interim === undefined) errors.push('field:interim');
  return errors;
}

// Assertions are declarative and never executed as code. Each alternative
// stands on its own; matching half of two different answers is not a pass.
function check(rule, { tool, input }, history) {
  if (tool !== rule.tool) return ['action'];
  const errors = history ? routingErrors(rule, input, history) : [];
  for (const [k, v] of Object.entries(rule.args ?? {})) {
    const actual = input[k];
    const ok = k === 'covers' && Array.isArray(v) && Array.isArray(actual)
      ? isDeepStrictEqual(new Set(actual), new Set(v))
      : isDeepStrictEqual(actual, v);
    if (!ok) errors.push('field:' + k);
  }
  for (const [key, values] of Object.entries(rule.contains ?? {})) {
    if (typeof input[key] !== 'string' || !values.every(fact => key === 'markdown'
      ? hasFact(input[key], fact) : input[key].includes(fact))) errors.push('missing:' + key);
  }
  for (const [key, values] of Object.entries(rule.excludes ?? {})) {
    if (values.some((fact) => String(input[key] ?? '').includes(fact))) errors.push('forbidden:' + key);
  }
  for (const key of rule.absent ?? []) if (Object.hasOwn(input, key)) errors.push('unexpected:' + key);
  for (const key of rule.present ?? []) if (!Object.hasOwn(input, key)) errors.push('missing:' + key);
  if (rule.exact && Object.keys(input).some((k) => !Object.hasOwn(rule.args, k))) errors.push('extra-fields');
  return errors;
}

export function nextAction(expect, call, history) {
  const alternatives = expect.anyOf.map(rule => check(rule, call, history));
  const closest = alternatives.filter((_, i) => expect.anyOf[i].tool === call.tool)
    .sort((a, b) => a.length - b.length)[0] ?? ['action'];
  const repeat = expect.originalError && !check(expect.originalError, call).length;
  const errors = repeat ? [...closest, 'original-error'] : closest;
  const pass = errors.length === 0;
  return {
    pass, errors, alternatives,
    outcome: !expect.originalError ? null : repeat ? 'repeated' : pass ? 'resolved' : 'other-error',
    visible: null, first: null,
  };
}

// No action is executed in a next-action case. Even custom tools are names
// and schemas only. Project the input explicitly; never spread the case.
export async function choose(scenario, actor, router, validateRouterCall) {
  const { history } = scenario.input;
  const dynamic = scenario.input.profile === 'router';
  const { tools, system, split } = dynamic ? router : scenario.input;
  const prompt = structuredClone({ history: publishedHistory(history, split), tools, system });
  const attempt = actor ? await actor(prompt) : { call: publishedCall(scenario.reference, split) };
  const score = nextAction(scenario.expect, operation(attempt.call, split), dynamic ? history : undefined);
  // A partial argument match cannot excuse a malformed tool call.
  if (dynamic && score.pass && validateRouterCall) {
    try {
      validateRouterCall(tools, attempt.call);
    } catch (error) {
      return { id: scenario.id, attempt, ...score, pass: false, errors: ['invalid-arguments'],
        validationError: error.message, outcome: scenario.expect.originalError ? 'other-error' : null };
    }
  }
  return { id: scenario.id, attempt, ...score };
}
