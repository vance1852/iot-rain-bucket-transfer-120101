import test from 'node:test';
import assert from 'node:assert/strict';
import { TrayModel } from '../lib/trays.mjs';
import { makeStation, RATING } from './helpers.mjs';

function trayWith(records, report = () => {}) {
  const station = makeStation();
  records.forEach(r => station.ingest(r));
  const model = new TrayModel(RATING, report);
  model.load(station.ledger.timeline());
  return model;
}

test('转移命令不改变归属，新托盘就位后才承接', () => {
  const model = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    { device: 'tray', kind: 'requestSwap', tick: 10, from: 'C', to: 'D' },
    { device: 'tray', kind: 'seat', tick: 14, tray: 'D' },
  ]);
  const s = model.session().stateAt(12);
  assert.equal(s.active, 'C');
  assert.equal(s.openGap.start, 10);
  const after = model.session().stateAt(14);
  assert.equal(after.active, 'D');
  assert.equal(after.openGap, null);
  assert.deepEqual(after.gaps, [{ start: 10, end: 14 }]);
});

test('称重加独立倒空确认才成为实测锚点', () => {
  const model = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    { device: 'tray', kind: 'weight', tick: 20, tray: 'C', ml: 30 },
  ]);
  let s = model.session().stateAt(21);
  assert.equal(s.anchors.length, 0);
  assert.equal(s.weights[0].stable, true);

  const confirmed = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    { device: 'tray', kind: 'weight', tick: 20, tray: 'C', ml: 30 },
    { device: 'tray', kind: 'empty', tick: 30, tray: 'C' },
  ]);
  s = confirmed.session().stateAt(31);
  assert.equal(s.anchors.length, 1);
  assert.deepEqual(s.anchors[0].reading, [29, 31]);
  assert.equal(s.anchors[0].emptyTick, 30);
});

test('稳定期不足的称重不能锚定', () => {
  const model = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    { device: 'tray', kind: 'weight', tick: 5, tray: 'C', ml: 10 }, // < dryInSec 8
  ]);
  const s = model.session().stateAt(6);
  assert.equal(s.weights[0].stable, false);
  assert.equal(s.anchors.length, 0);
});

test('称重超过托盘容量时登记越限', () => {
  const findings = [];
  const model = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'D' },
    { device: 'tray', kind: 'weight', tick: 20, tray: 'D', ml: 40 }, // D 容量 32
  ], f => findings.push(f));
  const s = model.session().stateAt(21);
  assert.equal(s.overflows.length, 1);
  assert.ok(findings.some(f => f.type === 'trayOverflow'));
});

test('计划查询：未就位不能称重，交换空档可被识别', () => {
  const model = trayWith([
    { device: 'tray', kind: 'seat', tick: 0, tray: 'C' },
    { device: 'tray', kind: 'requestSwap', tick: 10, from: 'C', to: 'D' },
  ]);
  assert.equal(model.canSwapAt('C', 'D', 12).ok, false);
  const fresh = trayWith([{ device: 'tray', kind: 'seat', tick: 0, tray: 'C' }]);
  assert.equal(fresh.canWeighAt('C', 4).ok, false); // 稳定期不足
  assert.equal(fresh.canWeighAt('C', 20).ok, true);
});
