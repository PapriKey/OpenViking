// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { casesJSONL } from './dataset-files.mjs';
import { deleteRuns, deleteSets, DeletionError, detail, runWithCosts, getSet, listRuns, listSets, runDir, read, validId } from './storage.mjs';

const web = fileURLToPath(new URL('./web/', import.meta.url));
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/guide.html', ['guide.html', 'text/html']],
  ['/review.html', ['review.html', 'text/html']],
  ['/superagent.svg', ['../../../packages/console/console/brand/superagent.svg', 'image/svg+xml']],
  ['/mark.svg', ['mark.svg', 'image/svg+xml']],
  ['/starter.json', ['../examples/author.json', 'application/json']],
  ['/history.jsonl', ['../examples/history.jsonl', 'application/x-ndjson']],
]);

function api(home, url) {
  const [, , resource, id, sub, item, n, extra] = url.split('/');
  if (extra !== undefined) return null;
  if (url === '/api/index') return { runs: listRuns(home), sets: listSets(home) };
  if (resource === 'sets' && id && !sub) return getSet(home, id);
  if (resource === 'runs' && id) {
    if (!sub) return runWithCosts(home, id);
    if (sub === 'set' && item === undefined) return read(path.join(runDir(home, id), 'set.json'));
    if (sub === 'cases') return detail(home, id, item, Number(n));
    if (sub === 'contexts' && /^[a-f0-9]{64}$/.test(item)) {
      return read(path.join(runDir(home, id), validId(item) + '.context.json'));
    }
  }
  return null;
}

async function remove(home, req, send, removeItems) {
  const reply = (status, body) => send(status, 'application/json', JSON.stringify(body));
  if (req.headers.origin !== 'http://' + req.headers.host) return reply(403, { error: '请从本机评测页面操作。' });
  if (req.headers['content-type'] !== 'application/json') return reply(415, { error: '请使用 JSON。' });
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 65536) return reply(413, { error: '本次选择过多，请分批删除。' });
    parts.push(chunk);
  }
  let selection;
  try { selection = JSON.parse(Buffer.concat(parts).toString()); }
  catch { return reply(400, { error: '无法读取要删除的记录。' }); }
  try {
    return reply(200, removeItems(home, selection));
  } catch (e) {
    if (e instanceof DeletionError) return reply(409, { error: e.message });
    if (e.code === 'ENOENT') return reply(404, { error: '部分所选项已不存在，请刷新后重试。' });
    throw e;
  }
}

export function createReportServer(home, cli = 'ovsa-bench') {
  return http.createServer(async (req, res) => {
    function send(status, type, data) {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(req.method === 'HEAD' ? '' : data);
    }
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? '')) return send(403, 'text/plain', 'Local requests only');
    try {
      if (req.method === 'POST' && req.url === '/api/runs/delete') return await remove(home, req, send, deleteRuns);
      if (req.method === 'POST' && req.url === '/api/sets/delete') return await remove(home, req, send, deleteSets);
      if (!['GET', 'HEAD'].includes(req.method)) return send(405, 'text/plain', 'Method not allowed');
      const url = req.url.split('?')[0];
      if (/^\/dist\/[a-zA-Z0-9_-]+\.(js|css|woff2)$/.test(url)) {
        const type = url.endsWith('.woff2') ? 'font/woff2' : url.endsWith('.js') ? 'text/javascript' : 'text/css';
        return send(200, type, fs.readFileSync(path.join(web, url)));
      }
      const asset = assets.get(url);
      if (url === '/' && cli === 'ovsa bench') {
        const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
        return send(200, 'text/html', html.replace('data-cli="ovsa-bench"', 'data-cli="ovsa bench"'));
      }
      if (asset) return send(200, asset[1], fs.readFileSync(path.join(web, asset[0])));
      const download = url.match(/^\/api\/sets\/([^/]+)\/cases\.jsonl$/);
      if (download) return send(200, 'application/x-ndjson', casesJSONL(getSet(home, download[1])));
      if (url.startsWith('/api/')) {
        const data = api(home, url);
        if (data) return send(200, 'application/json', JSON.stringify(data));
      }
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes(err.code) && !/^Invalid /.test(err.message)) {
        return send(500, 'text/plain', 'Report unavailable');
      }
    }
    send(404, 'text/plain', 'Not found');
  });
}
