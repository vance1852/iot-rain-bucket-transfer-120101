import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureStation, makeStation } from './helpers.mjs';

test('合成夹具：整场总量与实测锚点分解', async () => {
  const { report } = await fixtureStation();
  // 5 个已开始翻转 × 12ml；末斗残水在 179 被斗缘夹到 [6,9]，到整场末刻 180 再长 1 秒 → [6,11]。
  assert.equal(report.total.total[0], 66);
  assert.equal(report.total.total[1], 71);
  // C 盘称重 33±1 且 73 有独立 empty 确认，构成唯一实测锚点；
  // D 盘称重 24±1 没有 empty 确认，只能列入待确认。
  assert.equal(report.total.anchors.length, 1);
  assert.equal(report.total.anchors[0].tray, 'C');
  assert.deepEqual(report.total.proven, [32, 34]);
  // 未被实测证明的部分非负且与总量衔接。
  assert.ok(report.total.unproven[0] >= 0);
  assert.ok(report.total.unproven[1] >= report.total.unproven[0]);
});

test('C 盘称重与转斗在扣除交换空档后可同时成立，不误报矛盾', async () => {
  const { report } = await fixtureStation();
  const onC = report.findings.filter(f => f.type === 'weightTipContradiction' && f.tray === 'C');
  assert.equal(onC.length, 0);
});

test('D 盘称重与转斗无法同时成立时保留双方读数与设备状态', async () => {
  const { station, report } = await fixtureStation();
  const c = report.findings.find(f => f.type === 'weightTipContradiction' && f.tray === 'D');
  assert.ok(c);
  assert.deepEqual(c.weightReading, [23, 25]);
  assert.equal(c.equipmentState.bucketStarted, 5);
  assert.equal(c.equipmentState.activeTray, 'D');
  assert.equal(c.equipmentState.inDeadZone, false);
  // 矛盾进入历史留档，供站务员复查。
  assert.ok(station.history.some(h => h.findings.some(f => f.type === 'weightTipContradiction')));
});

test('光学头在雨强切换失准时降级，且不否证机械量', async () => {
  const { report } = await fixtureStation();
  const conflicts = report.findings.filter(f => f.type === 'opticalConflict');
  assert.equal(conflicts.length, 3);
  for (const w of report.windows) assert.equal(w.optical.deRated, true);
});

test('死区与交换空档都作为带水量上界的盲区暴露', async () => {
  const { report } = await fixtureStation();
  const dead = report.blindZones.filter(z => z.kind === 'tipDeadZone');
  const gaps = report.blindZones.filter(z => z.kind === 'trayGap');
  assert.equal(dead.length, 5);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0].span, [59, 62]);
  assert.equal(gaps[0].boundMl, 6);
});

test('分钟雨强跃升在区间严格分离时确认', () => {
  const station = makeStation(undefined, { windows: [[0, 60], [60, 120]], storm: [0, 120] });
  // 第一窗 1 斗（12ml，速率 0.2），第二窗 4 斗（48ml，速率 0.8）。
  station.ingestMany([
    { device: 'bucket', kind: 'tipStart', tick: 30, number: 1 },
    { device: 'bucket', kind: 'tipEnd', tick: 32, number: 1 },
    { device: 'bucket', kind: 'tipStart', tick: 70, number: 2 },
    { device: 'bucket', kind: 'tipEnd', tick: 72, number: 2 },
    { device: 'bucket', kind: 'tipStart', tick: 80, number: 3 },
    { device: 'bucket', kind: 'tipEnd', tick: 82, number: 3 },
    { device: 'bucket', kind: 'tipStart', tick: 90, number: 4 },
    { device: 'bucket', kind: 'tipEnd', tick: 92, number: 4 },
    { device: 'bucket', kind: 'tipStart', tick: 100, number: 5 },
    { device: 'bucket', kind: 'tipEnd', tick: 102, number: 5 },
  ]);
  const report = station.rebuild('跃升构造');
  assert.ok(report.windows[1].surge);
  assert.equal(report.windows[0].surge, null);
});

test('晚到事实产生修订版，已发布雨强与修订原因保留', async () => {
  const { station, report } = await fixtureStation();
  const before = report.windows[0].volume;
  station.ingest({ device: 'bucket', kind: 'bucketTop', tick: 30, ml: [5, 7] });
  const revised = station.rebuild('补送断线期间斗缘读回');
  const versions = station.windowRevisions(0);
  assert.equal(versions.length, 2);
  assert.deepEqual(versions[0].volume, before); // 旧版不被覆盖
  assert.match(versions[1].reason, /补送断线期间斗缘读回/);
  assert.equal(revised.lateEventIds.length, 1);
});

test('不可调和矛盾保留双方读数与复查所需设备状态', () => {
  const station = makeStation(undefined, { windows: [[0, 60]], storm: [0, 60] });
  station.ingestMany([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    // 4 斗 = 48ml 机械承接
    ...[10, 20, 30, 40].flatMap((t, i) => [
      { device: 'bucket', kind: 'tipStart', tick: t, number: i + 1 },
      { device: 'bucket', kind: 'tipEnd', tick: t + 2, number: i + 1 },
    ]),
    // 称重只有 10±1，与 48ml 机械量在误差内无法同时成立。
    { device: 'tray', kind: 'weight', tick: 50, tray: 'C', ml: 10 },
  ]);
  const report = station.rebuild('制造称重转斗矛盾');
  const c = report.findings.find(f => f.type === 'weightTipContradiction');
  assert.ok(c);
  assert.deepEqual(c.weightReading, [9, 11]);
  assert.equal(c.equipmentState.bucketStarted, 4);
  assert.equal(c.equipmentState.activeTray, 'C');
  // 历史留档同样保留。
  assert.equal(station.history.length, 1);
});

test('乱序入账后重放结果一致（一本账、可重建）', async () => {
  const { data } = await fixtureStation();
  const a = makeStation(data.rating, data.clock);
  const b = makeStation(data.rating, data.clock);
  a.ingestMany(data.events);
  b.ingestMany([...data.events].reverse());
  const ra = a.rebuild('正序');
  const rb = b.rebuild('逆序');
  assert.deepEqual(ra.total, rb.total);
  assert.deepEqual(ra.windows.map(w => w.volume), rb.windows.map(w => w.volume));
});
