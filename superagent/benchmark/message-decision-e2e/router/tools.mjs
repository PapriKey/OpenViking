// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// Only the scope of this benchmark lives here. Descriptions, parameters
// and supported options come from the target Daemon's Router socket.
export const routerTools = ['reply_message', 'send_message', 'stay_silent', 'task'];
export const taskActions = ['create', 'route', 'stop'];

// The suite describes operations once. Only the target's published tools
// and its own mapping determine how those operations appear on the wire.
function matches(name, extraTools, split) {
  const group = split?.[name]?.tool ?? name;
  return routerTools.includes(group) || extraTools.includes(group);
}

export function selectTools(definitions, extraTools = [], split) {
  const selected = definitions.filter(t => matches(t.name, extraTools, split));
  // Connectors can publish a subset of a family (e.g. list but not members).
  const present = new Set(selected.map(t => split?.[t.name]?.tool ?? t.name));
  const missing = [...routerTools, ...extraTools].filter(name => !present.has(name));
  if (missing.length) throw new Error('Target Router is missing required tools: ' + missing.join(', '));
  const actions = split ? selected.map(t => split[t.name]).filter(op => op?.tool === 'task').map(op => op.action)
    : selected.find(t => t.name === 'task').inputSchema.properties.action?.enum ?? [];
  for (const action of taskActions) {
    if (!actions.includes(action)) throw new Error('Target task tool is missing action: ' + action);
  }
  return selected.map(({ name, description, inputSchema }) =>
    ({ type: 'function', name, description, parameters: inputSchema, strict: false }));
}

// Only the input selects tools. A neighbour's tools and the expected answer
// must not change a question's prompt when running it in a larger set.
export function profileFor({ system, tools, split }, { extraTools = [] } = {}) {
  return { system, tools: tools.filter(t => matches(t.name, extraTools, split)), split };
}

// Adapt only fixtures. A model's actual call must pass the selected tool's
// real validator unmodified, and appears verbatim in the evidence.
export function publishedCall(call, split) {
  if (!split) return call;
  const entry = Object.entries(split).find(([, op]) => op.tool === call.tool && op.action === call.input.action);
  if (!entry) return call;
  const { action, ...input } = call.input;
  if (call.tool === 'timer' && action === 'finish' && 'result_delivery' in input) {
    input.delivery = input.result_delivery;
    delete input.result_delivery;
  }
  return { tool: entry[0], input };
}

export function operation(call, split) {
  if (!split || !Object.hasOwn(split, call.tool)) return call;
  const { tool, action } = split[call.tool];
  const input = { ...call.input, action };
  if (tool === 'timer' && action === 'finish' && 'delivery' in input) {
    input.result_delivery = input.delivery;
    delete input.delivery;
  }
  return { tool, input };
}

export function publishedHistory(history, split) {
  if (!split) return history;
  return history.map(row => {
    if (row.type === 'function_call') {
      const call = publishedCall({ tool: row.name, input: JSON.parse(row.arguments) }, split);
      return { ...row, name: call.tool, arguments: JSON.stringify(call.input) };
    }
    // Only the generated receipt at the end of a timer input names its tool.
    if (row.role === 'user' && row.content.startsWith('[source=timer ')) {
      const at = row.content.lastIndexOf('Finish this occurrence using timer with action="finish" and occurrence_id=');
      if (at >= 0) return { ...row, content: row.content.slice(0, at) + row.content.slice(at)
        .replace('timer with action="finish" and', 'finish_timer_occurrence with').replaceAll('result_delivery', 'delivery') };
    }
    return row;
  });
}
