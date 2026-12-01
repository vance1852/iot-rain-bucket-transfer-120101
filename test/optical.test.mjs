import test from 'node:test';
import assert from 'node:assert/strict';
import { OpticalModel } from '../lib/optical.mjs';
import { makeStation, RATING } from './helpers.mjs';

function opticalWith(records) {
  const station = makeStation();
  records.forEach(r => station.ingest(r));
  const model = new OpticalModel(RATING);
  model.load(station.ledger.timeline());
  return model;
}

test('光学计数经历史系数带换算为软包络并受进水上界约束', () => {
  const model = opticalWith([{ device: 'opt', kind: 'drops', span: [0, 60], value: 100 }]);
  const m = model.minuteAt(0);
  assert.deepEqual(m.volume, [70, 150]);
  // 雨强上界 2ml/s × 60s = 120ml，软包络被硬约束夹住。
  assert.ok(m.rate[1] <= RATING.maxInflowMlPerSecond);
});

test('降级只打标记不改原始计数', () => {
  const model = opticalWith([{ device: 'opt', kind: 'drops', span: [0, 60], value: 50 }]);
  const m = model.minuteAt(0);
  const degraded = model.deRate(m, '雨强切换失准');
  assert.equal(degraded.deRated, true);
  assert.equal(m.deRated, false); // 原对象未被改写
  assert.equal(degraded.drops, 50);
});
