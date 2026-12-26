// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { createHash } from 'node:crypto';
import { assembleConversationPolicy, rolePresetText } from '../../../packages/daemon/src/conversation-policy.mjs';

// Build the target's policy with its bundled defaults. Never copy the local
// instance's Soul, binary paths, connector configuration or credentials.
export function routerInstructions({ agentName, compactTools }) {
  const policy = assembleConversationPolicy({
    agentName, compactTools, scheduler: 'workers', connectors: ['lark'],
    soulText: rolePresetText('colleague'), upgradeTarget: 'bench', projectDir: '/ovsa-bench',
    larkCliBin: 'lark-cli', slackCliBin: 'slack', ripgrepBin: 'rg', dwsCliBin: null,
  });
  return policy + '\n\nYou are the Router. Choose one next action from the available tools per response. ' +
    'Only text deliveries in markdown are available. While work remains, you will receive tool results before choosing again.';
}

export function parseCall(body) {
  const calls = (body.output ?? []).filter((item) => item.type === 'function_call');
  if (calls.length !== 1) return { tool: 'invalid_call_count', input: { count: calls.length } };
  try {
    const input = JSON.parse(calls[0].arguments);
    if (input && typeof input === 'object' && !Array.isArray(input)) return { tool: calls[0].name, input };
  } catch {}
  return { tool: 'invalid_arguments', input: {} };
}

export const settings = {
  store: false, temperature: 0, thinking: { type: 'disabled' }, max_output_tokens: 600, tool_choice: 'required',
};

// Deliberately construct the model request from this small projection. A
// benchmark case (especially a label, a later turn or a source ID) is not a request.
export function requestBody({ history, tools, system }, model) {
  return { model, ...settings, input: [{ role: 'system', content: system }, ...history], tools };
}

export function arkActor({ model, key, send = fetch }) {
  if (!/^ep-[a-zA-Z0-9-]+$/.test(model ?? '') || !key?.trim()) {
    throw new Error('Set ARK_EP and ARK_API_KEY for live runs.');
  }
  return async (prompt) => {
    const body = JSON.stringify(requestBody(prompt, model));
    const hash = createHash('sha256').update(body).digest('hex');
    const start = Date.now();
    const response = await send('https://ark.cn-beijing.volces.com/api/v3/responses', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body,
    });
    if (!response.ok) throw new Error('Ark HTTP ' + response.status);
    const result = await response.json();
    if (result.error || result.status === 'failed') throw new Error('Ark response failed');
    const call = parseCall(result);
    const responseInfo = { hash, call, usage: result.usage, ms: Date.now() - start };
    // Preserve multi-call proposals for review. They are neither executed
    // nor injected into the retry as if the tools had actually run.
    if (call.tool === 'invalid_call_count' && call.input.count > 1) {
      responseInfo.rejectedCalls = result.output.filter(item => item.type === 'function_call')
        .map(item => ({ name: item.name, arguments: item.arguments }));
    }
    return responseInfo;
  };
}
