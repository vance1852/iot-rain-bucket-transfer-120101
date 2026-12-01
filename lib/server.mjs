// 本地测量台 HTTP 服务：只读查询 + 受控入账/重建/计划，全部回环使用。

import { createServer } from 'node:http';
import { Planner } from './planner.mjs';

function send(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createApp(station) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });

      if (req.method === 'GET' && path === '/state') {
        return send(res, 200, station.report ?? { note: '尚未重建' });
      }
      if (req.method === 'GET' && path === '/windows') {
        return send(res, 200, station.report?.windows ?? []);
      }
      const windowMatch = path.match(/^\/windows\/(\d+)$/);
      if (req.method === 'GET' && windowMatch) {
        const start = Number(windowMatch[1]);
        const view = station.report?.windows.find(w => w.span[0] === start);
        if (!view) return send(res, 404, { error: `没有从 tick ${start} 开始的窗口` });
        return send(res, 200, { current: view, revisions: station.windowRevisions(start) });
      }
      if (req.method === 'GET' && path === '/total') {
        return send(res, 200, { current: station.report?.total ?? null, revisions: station.totalRevisions() });
      }
      if (req.method === 'GET' && path === '/blind-zones') {
        return send(res, 200, station.report?.blindZones ?? []);
      }
      if (req.method === 'GET' && path === '/contradictions') {
        return send(res, 200, { current: station.report?.findings ?? [], history: station.history });
      }
      if (req.method === 'GET' && path === '/ledger') {
        return send(res, 200, {
          highWater: station.ledger.highWater,
          entries: station.ledger.entries.map(e => ({ id: e.id, seq: e.seq, late: e.late, record: e.record })),
        });
      }

      if (req.method === 'POST' && path === '/ingest') {
        const body = await readJson(req);
        const records = Array.isArray(body.records) ? body.records : [body.record ?? body];
        const entries = records.filter(Boolean).map(r => station.ingest(r));
        station.rebuild(body.reason ?? 'HTTP 入账后重建');
        return send(res, 201, { ingested: entries.map(e => ({ id: e.id, late: e.late })) });
      }
      if (req.method === 'POST' && path === '/rebuild') {
        const body = await readJson(req);
        return send(res, 200, station.rebuild(body.reason ?? '手动重建'));
      }
      if (req.method === 'POST' && path === '/plan') {
        const body = await readJson(req);
        const planner = new Planner(station);
        return send(res, 200, planner.plan(body.requests ?? [], body.options ?? {}));
      }
      return send(res, 404, { error: '未知路由', method: req.method, path });
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  });
}

export async function listen(app, port = 0, host = '127.0.0.1') {
  await new Promise(resolve => app.listen({ host, port }, resolve));
  return app.address();
}
