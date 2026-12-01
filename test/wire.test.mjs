import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRelay, ingestConnection, lineRecords } from '../lib/wire.mjs';
import { makeStation } from './helpers.mjs';

test('分片在换行边界切开时按行重组为完整 JSON', async () => {
  const { Readable } = await import('node:stream');
  const lines = ['{"a":1}', '{"b":2}', ''];
  const chunks = [Buffer.from(lines[0] + '\n{' ), Buffer.from('"b":2}\n')];
  const got = [];
  for await (const msg of lineRecords(Readable.toWeb(Readable.from(chunks)))) got.push(msg);
  assert.deepEqual(got, [{ a: 1 }, { b: 2 }]);
});

test('经回环中继重放两个会话后，全部记录进入同一本账', async () => {
  const sessions = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const relay = createRelay(sessions, { once: true });
  relay.listen({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  try {
    const station = makeStation();
    const feeder = ingestConnection(station, {
      port: relay.address().port,
      reconnectMs: 10,
      maxAttempts: sessions.length + 1,
      stopAfterStreams: sessions.length,
    });
    const result = await feeder.run();
    assert.equal(result.completed, 2);
    const expected = sessions.reduce((n, chunks) =>
      n + Buffer.concat(chunks.map(c => Buffer.from(c, 'hex'))).toString('utf8').trim().split('\n').length, 0);
    assert.equal(station.ledger.entries.length, expected);
    // 重建不依赖到达顺序，总量闭合。
    const report = station.rebuild('回环取数重建');
    assert.equal(report.total.total[0], 66);
  } finally {
    if (!relay.closed) relay.close();
  }
});
