import test from 'node:test';
import assert from 'node:assert/strict';
import { BucketModel } from '../lib/bucket.mjs';
import { makeStation, RATING } from './helpers.mjs';

function bucketWith(records, report = () => {}) {
  const station = makeStation();
  records.forEach(r => station.ingest(r));
  const model = new BucketModel(RATING, report);
  model.load(station.ledger.timeline());
  return model;
}

test('整斗脉冲累计，残水以进水上界包络', () => {
  const model = bucketWith([
    { device: 'bucket', kind: 'tipStart', tick: 10, number: 1 },
    { device: 'bucket', kind: 'tipEnd', tick: 12, number: 1 },
  ]);
  const at20 = model.session().stateAt(20);
  assert.equal(at20.started, 1);
  assert.equal(at20.ended, 1);
  // 归位后 8 秒内最多再进 16ml，被斗容夹到 12。
  assert.deepEqual(at20.residual, [0, 12]);
});

test('短窗无脉冲不代表零雨：残水上界随时间增长', () => {
  const model = bucketWith([]);
  const at30 = model.session().stateAt(30);
  assert.equal(at30.started, 0);
  assert.deepEqual(at30.caught, [0, 12]); // 没有脉冲但斗内可能已蓄水
});

test('死区中开始未归位的翻转计入承接、不计入已翻出', () => {
  const model = bucketWith([
    { device: 'bucket', kind: 'tipStart', tick: 40, number: 1 },
  ]);
  const at45 = model.session().stateAt(45);
  assert.equal(at45.started, 1);
  assert.equal(at45.ended, 0);
  assert.equal(at45.inDead, true);
  assert.deepEqual(at45.caught, [12, 12]);
  assert.deepEqual(at45.dumped, [0, 0]);
});

test('斗缘读回收窄残水；不相交时保留矛盾不合并', () => {
  const findings = [];
  const model = bucketWith([
    { device: 'bucket', kind: 'bucketTop', tick: 10, ml: [4, 6] },
  ], f => findings.push(f));
  const at10 = model.session().stateAt(10);
  assert.deepEqual(at10.residual, [4, 6]);

  const conflict = bucketWith([
    // 传播残水上界在 tick 5 最多 10ml，斗缘声称 11..12，不相交。
    { device: 'bucket', kind: 'bucketTop', tick: 5, ml: [11, 12] },
  ], f => findings.push(f));
  const s = conflict.session().stateAt(5);
  assert.ok(findings.some(f => f.type === 'rimConflict'));
  assert.deepEqual(s.residual, [0, 10]); // 未被强行取交
});

test('窗口水量跨死区与斗缘约束后仍为闭区间', () => {
  const model = bucketWith([
    { device: 'bucket', kind: 'tipStart', tick: 24, number: 1 },
    { device: 'bucket', kind: 'tipEnd', tick: 26, number: 1 },
    { device: 'bucket', kind: 'bucketTop', tick: 57, ml: [9, 11] },
    { device: 'bucket', kind: 'tipStart', tick: 59, number: 2 },
  ]);
  const vol = model.windowVolume(0, 60);
  assert.ok(vol[0] >= 0 && vol[1] <= RATING.maxInflowMlPerSecond * 60);
  assert.ok(vol[0] <= vol[1]);
});
