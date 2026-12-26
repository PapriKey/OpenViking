// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startMockEnv, textMessage } from '../../../packages/daemon/test/mock-env.mjs';
import { callTool, listTools, requestAction } from '../../../packages/daemon/src/actions/client.mjs';
import { LEGACY_TO_COMPACT_TOOL, TOOLS, dropIgnoredInput, validateActionInput, validateInput } from '../../../packages/daemon/src/actions/tools.mjs';
import { normalizeEvent } from '../../../packages/daemon/src/event.mjs';
import { MAX_HOLD_MS } from '../../../packages/daemon/src/release-gate.mjs';
import { routerInstructions } from './actor.mjs';
import { routerTools, selectTools } from './tools.mjs';

const id = (...parts) => createHash('sha256').update(parts.join('/')).digest('hex').slice(0, 32);
const agentName = '机器人';

// Use the target checkout's validators, without sending a tool request.
// Permissions, delivery and side effects are outside a single-step check.
export function validateRouterCall(tools, { tool, input }) {
  const published = tools.find(t => t.name === tool);
  if (!published) throw new Error('Unavailable Router tool: ' + tool);
  const definition = TOOLS.find(t => t.name === tool);
  const args = dropIgnoredInput(definition, input);
  validateActionInput(definition, args);
  validateInput(published.parameters, args);
}

export function message(scenario, line, index) {
  const { channel } = scenario;
  const { key, where, text, author, mention } = line;
  // Paired cases run in separate worlds. Keep incidental IDs constant
  // when only the user's instruction changes.
  const ref = (type, value) => id(scenario.source?.family ?? scenario.id, type, value);
  const inThread = where === 'thread' || (channel === 'thread' && where === 'here');
  return {
    eventId: ref('event', key), messageId: 'om_' + ref('message', key),
    chatId: 'oc_' + ref('chat', where === 'chat' ? 'second' : 'first'),
    chatType: channel === 'p2p' ? 'p2p' : 'group',
    threadId: inThread ? 'omt_' + ref('topic', where) : null,
    // The topic already exists before the sample. Without a root, Lark's
    // parser treats each current message as the root of its own history.
    rootId: inThread ? 'om_' + ref('root', where) : null,
    senderId: line.owner ? 'ou_mockOwner12345' : 'ou_' + ref('sender', author),
    text: mention ? '@_user_1 ' + text : text,
    ...(mention && { mentions: [{ key: '@_user_1', name: mention,
      id: { open_id: mention === agentName ? 'ou_mockSelf123456' : 'ou_' + ref('sender', mention) } }] }),
    createTimeMs: Date.UTC(2026, 0, 1, 9, index),
  };
}

// Real ingress, task queue, report settlement, action socket, outbox and
// decisions. Time only advances on the listen gate between scripted turns.
// The fake worker is allowed to use exactly its own task's authority.
export async function openWorld(scenario, extraTools = [], layout) {
  const env = await startMockEnv({
    config: {
      agentName, scheduler: 'workers', onboarding: 'off', naturalWriting: false, explicitSilence: true,
      ...(layout && { compactTools: layout === 'compact' }),
      taskProgressEnabled: extraTools.includes('send_task_progress'),
      decisionReminderLimit: 0, maxEventAgeMs: Number.MAX_SAFE_INTEGER, maxLarkDeliveryLagMs: 0,
    },
    prepare(dir) {
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'data/listen.json'), '{"*":"all"}');
    },
    codex: { behavior: 'controlled' },
  });
  const { store, harness, inbox, tasks } = env.daemon;
  const split = env.config.compactTools ? undefined : LEGACY_TO_COMPACT_TOOL;
  const endpoint = { client: 'mcp', socketPath: env.config.actionSocketPath, authority: store.getCognitionState().authorityToken };
  const query = (sql) => store.db.prepare(sql).all();
  const refs = {};
  // The mock chat API has no real membership directory. Supply the same
  // connector metadata as Lark, before the daemon stores or renders it.
  const audiences = new Map();
  const prepare = harness.prepareEvent.bind(harness);
  harness.prepareEvent = (event) => {
    const external = audiences.get(event.eventId);
    if (external === undefined) return prepare(event);
    return prepare(normalizeEvent({ ...event.envelope, conversation: { ...event.conversation, external } }));
  };
  // Context lines for earlier replies use the outbox reservation time.
  // Put them on the fixture clock too, to keep comparisons deterministic.
  const reserve = store.reserveOutbox.bind(store);
  store.reserveOutbox = (action) => reserve(action, Object.values(refs).at(-1).createTimeMs + 30_000);
  const gate = harness.listen.gate;
  let clock = 0;
  gate.now = () => performance.now() + clock;
  gate.settleMs = 40;
  inbox.wakeDelayMs = 100;

  const workers = new Map();
  tasks.executor = {
    start({ task, authority }) {
      const { promise, resolve } = Promise.withResolvers();
      const worker = { authority, finish() {
        workers.delete(task.id);
        resolve({ text: '' });
      } };
      workers.set(task.id, worker);
      return { done: promise, stop: worker.finish };
    },
  };

  let offset = 0;
  const read = () => {
    const entries = env.codexInput();
    const seen = entries.slice(offset).map((entry) => entry.text);
    offset = entries.length;
    return seen;
  };
  async function receive(lines) {
    clock += MAX_HOLD_MS + 1;
    for (const line of lines) {
      const input = message(scenario, line, Object.keys(refs).length);
      if (line.external !== undefined) audiences.set(input.eventId, line.external);
      env.receive(textMessage(input));
      refs[line.key] = input;
    }
    // A follow-up can be held behind TURN_GRACE_MS. Release the whole
    // scripted batch once indexed, independent of its wording or target.
    const indexed = store.db.prepare('SELECT seq FROM connector_events WHERE event_id = ?');
    await env.waitFor(() => lines.every(({ key }) => indexed.get(refs[key].eventId)));
    clock += MAX_HOLD_MS + 1;
    gate.run();
    for (const { key } of lines) {
      const input = refs[key];
      const accepted = () => store.db.prepare("SELECT seq FROM connector_events WHERE event_id = ? AND status = 'DONE' AND listen IS NULL").get(input.eventId);
      await env.waitFor(accepted);
      input.seq = accepted().seq;
    }
  }
  async function report(data, job) {
    const candidates = job ? store.db.prepare('SELECT id FROM tasks WHERE origin_seq = ?').all(refs[job].seq)
      : query('SELECT id FROM tasks');
    if (candidates.length !== 1) throw new Error('Expected one Worker for this report');
    const taskId = candidates[0].id;
    await env.waitFor(() => workers.has(taskId));
    const worker = workers.get(taskId);
    const socket = { ...endpoint, authority: worker.authority };
    await callTool(socket, 'task_check', {});
    await callTool(socket, 'task_report', data);
    worker.finish();
  }
  return {
    refs,
    async profile() {
      return { system: routerInstructions(env.config), tools: selectTools(await listTools(endpoint), extraTools, split), split };
    },
    async start(step) {
      if (step.report) await report(step.report, step.job);
      else await receive(step.messages);
      const tags = step.report ? ['[task report]'] : step.messages.map(({ key }) => 'event=' + refs[key].eventId);
      await env.waitFor(() => tags.every((tag) => env.codexInput().slice(offset).some((entry) => entry.text.includes(tag))));
      return read();
    },
    async inject(line) {
      await receive([line]);
    },
    async followUp(line) {
      // A stale refusal flushes a waiting line into the live turn. Do not
      // invent or attach the expected correction to the actual tool error.
      if (line) {
        // A refusal in another thread (e.g. group membership changed)
        // may leave this message in the inbox. Use the real handoff.
        const ref = refs[line.key];
        inbox.check({ chatId: ref.chatId, threadId: ref.threadId });
        await env.waitForCodexInput(new RegExp('event=' + ref.eventId));
      }
      return read();
    },
    async call({ tool, input }) {
      const allowed = routerTools.includes(tool) || split?.[tool]?.tool === 'task';
      if (!allowed || !input || typeof input !== 'object' || Array.isArray(input) ||
          ['file_path', 'card_images', 'card', 'file_key', 'sticker', 'choices'].some((key) => key in input)) {
        return { ok: false, error: 'Only text and the listed Router actions are available in this simulation.' };
      }
      return requestAction(endpoint, 'POST', '/v1/call', { tool, input });
    },
    finish: () => env.completeTurn(),
    snapshot() {
      return {
        messages: env.replies(),
        outbox: query(`SELECT o.id, o.action, o.chat_id, o.inbound_seq, o.status,
          json_extract(j.detail_json, '$.interim') AS interim, json_extract(j.detail_json, '$.reportIds') AS reportIds
          FROM outbox o LEFT JOIN cognition_journal j ON j.dedupe_key = 'outbox:' || o.id ORDER BY o.id`)
          .map(row => ({ ...row, interim: !!row.interim, reportIds: JSON.parse(row.reportIds) })),
        decisions: query('SELECT seq, outcome, covered_by FROM decisions ORDER BY seq'),
        tasks: query('SELECT id, status, origin_seq, parent_id, round, ended_at_ms IS NOT NULL AS ended FROM tasks ORDER BY id'),
        owners: query('SELECT task_id, seq, role, round FROM task_inputs ORDER BY id'),
        reports: query(`SELECT r.id, r.task_id, r.round, r.state, d.settled_by, d.outbox_id
          FROM task_reports r LEFT JOIN task_report_deliveries d ON d.report_id = r.id ORDER BY r.id`),
        blocked: env.activities('delivery.blocked').map(({ metadata }) => metadata.code),
      };
    },
    close: () => env.stop(),
  };
}
