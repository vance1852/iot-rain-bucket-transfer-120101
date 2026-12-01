import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp, listen } from '../lib/server.mjs';
import { fixtureStation, getJson, postJson, makeStation } from './helpers.mjs';

async function withServer(station) {
  const app = createApp(station);
  await listen(app, 0);
  const base = `http://127.0.0.1:${app.address().port}`;
  return { base, app };
}

test('健康检查与窗口上下界查询', async () => {
  const { station } = await fixtureStation();
  const { base, app } = await withServer(station);
  try {
    assert.deepEqual((await getJson(base, '/health')).body, { ok: true });
    const windows = (await getJson(base, '/windows')).body;
    assert.equal(windows.length, 3);
    for (const w of windows) {
      assert.ok(w.rate[0] <= w.rate[1]);
      assert.ok(Array.isArray(w.deadZones));
    }
    const one = await getJson(base, '/windows/60');
    assert.equal(one.status, 200);
    assert.equal(one.body.current.span[0], 60);
    assert.ok(one.body.revisions.length >= 1);
    assert.equal((await getJson(base, '/windows/999')).status, 404);
  } finally {
    app.close();
    await once(app, 'close');
  }
});

test('累计量查询给出实测证明部分与待确认称重原因', async () => {
  const { station } = await fixtureStation();
  const { base, app } = await withServer(station);
  try {
    const { body } = await getJson(base, '/total');
    assert.deepEqual(body.current.proven, [32, 34]);
    assert.ok(body.current.pendingWeights.some(w => /倒空触点|稳定期/.test(w.reason)));
  } finally {
    app.close();
    await once(app, 'close');
  }
});

test('POST /ingest 晚到事件后修订版可查，旧版保留', async () => {
  const { station } = await fixtureStation();
  const { base, app } = await withServer(station);
  try {
    const before = (await getJson(base, '/windows/0')).body.current.volume;
    const r = await postJson(base, '/ingest', {
      reason: 'HTTP 晚到斗缘',
      record: { device: 'bucket', kind: 'bucketTop', tick: 30, ml: [5, 7] },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.ingested[0].late, true);
    const after = await getJson(base, '/windows/0');
    assert.equal(after.body.revisions.length, 2);
    assert.deepEqual(after.body.revisions[0].volume, before);
  } finally {
    app.close();
    await once(app, 'close');
  }
});

test('POST /plan 返回动作与不可消除盲区', async () => {
  const { station } = await fixtureStation();
  const { base, app } = await withServer(station);
  try {
    const r = await postJson(base, '/plan', {
      requests: [{ type: 'holdWindow', span: [60, 120] }, { type: 'fullWeigh', by: 180 }],
    });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.actions));
    assert.ok(r.body.blindZones.some(z => 'boundMl' in z));
  } finally {
    app.close();
    await once(app, 'close');
  }
});

test('矛盾与台账路由可追溯，非法记录返回 400', async () => {
  const station = makeStation();
  const { base, app } = await withServer(station);
  try {
    const bad = await postJson(base, '/ingest', { record: { device: 'bucket' } });
    assert.equal(bad.status, 400);
    const ledger = await getJson(base, '/ledger');
    assert.equal(ledger.status, 200);
    assert.deepEqual(ledger.body.entries, []);
  } finally {
    app.close();
    await once(app, 'close');
  }
});
