// 本地测量台服务入口。
//   node server.mjs [资料目录] [--port 7163] [--wire]
// 默认直接载入 records.json；--wire 改为经回环中继重放 wire.json 的两个 TCP 会话。

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { readInput } from './input.mjs';
import { Station } from './lib/station.mjs';
import { createApp, listen } from './lib/server.mjs';
import { createRelay, ingestConnection } from './lib/wire.mjs';

function parseArgs(argv) {
  const args = { port: Number(process.env.PORT ?? 7163), wire: false, dir: 'fixtures' };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--wire') args.wire = true;
    else if (rest[i] === '--port') args.port = Number(rest[++i]);
    else if (!rest[i].startsWith('--')) args.dir = rest[i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  const { records } = await readInput(args.dir);
  const station = new Station(records.rating, records.clock);

  if (args.wire) {
    const wireSessions = JSON.parse(await readFile(join(resolve(args.dir), 'wire.json'), 'utf8'));
    const relay = createRelay(wireSessions, { once: true });
    relay.listen({ host: '127.0.0.1', port: 0 });
    await once(relay, 'listening');
    const { port } = relay.address();
    const feeder = ingestConnection(station, {
      port,
      maxAttempts: wireSessions.length + 1,
      stopAfterStreams: wireSessions.length,
    });
    await feeder.run();
    await once(relay, 'close');
  } else {
    station.ingestMany(records.events);
    station.rebuild('资料目录事件直接载入');
  }

  const app = createApp(station);
  const address = await listen(app, args.port);
  const base = `http://127.0.0.1:${address.port}`;
  console.log(JSON.stringify({
    service: 'rain-bench',
    mode: args.wire ? 'wire' : 'file',
    base,
    events: station.ledger.entries.length,
    windows: station.report.windows.map(w => ({
      span: w.span,
      rate: w.rate,
      volume: w.volume,
      surge: w.surge ? '跃升' : null,
      opticalDeRated: w.optical?.deRated ?? null,
    })),
    total: { total: station.report.total.total, proven: station.report.total.proven },
    blindZones: station.report.blindZones.length,
    contradictions: station.report.findings.length,
    routes: ['/state', '/windows', '/windows/:start', '/total', '/blind-zones', '/contradictions', '/ledger', 'POST /ingest', 'POST /rebuild', 'POST /plan'],
  }, null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(err => { console.error(err); process.exit(1); });
}
