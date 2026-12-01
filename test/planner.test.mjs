import test from 'node:test';
import assert from 'node:assert/strict';
import { Planner } from '../lib/planner.mjs';
import { fixtureStation, makeStation } from './helpers.mjs';

test('受保窗口遇容量冲突时暴露具体盲区而非扰动窗口', async () => {
  const { station } = await fixtureStation();
  const plan = new Planner(station).plan([{ type: 'holdWindow', span: [60, 120] }]);
  const zone = plan.blindZones.find(z => z.kind === 'windowAtCapacity');
  assert.ok(zone);
  assert.deepEqual(zone.span, [60, 120]);
  assert.ok(zone.reason.includes('D'));
});

test('整场独立称重：存在稳定机会时给出称重与倒空时刻', () => {
  const station = makeStation();
  station.ingest({ device: 'tray', kind: 'seat', tick: 0, tray: 'C' });
  station.rebuild('计划器基线');
  const plan = new Planner(station).plan([{ type: 'fullWeigh', by: 60 }]);
  const weigh = plan.actions.find(a => a.type === 'weigh');
  assert.ok(weigh);
  assert.equal(weigh.tray, 'C');
  assert.ok(weigh.emptyBy <= 60);
  assert.equal(plan.feasible, true);
});

test('全程被受保窗口占满时无称重机会，暴露 noWeighSlot', () => {
  const station = makeStation(undefined, { windows: [[0, 60]], storm: [0, 60] });
  station.ingest({ device: 'tray', kind: 'seat', tick: 0, tray: 'C' });
  station.rebuild('计划器基线');
  const plan = new Planner(station).plan(
    [{ type: 'holdWindow', span: [0, 60] }, { type: 'fullWeigh', by: 60 }],
    { horizon: 60 },
  );
  assert.ok(plan.blindZones.some(z => z.kind === 'noWeighSlot'));
});

test('容量驱动的预防性换盘只落在受保窗口之外', async () => {
  const { station } = await fixtureStation();
  const plan = new Planner(station).plan(
    [{ type: 'holdWindow', span: [60, 120] }],
    { horizon: 180 },
  );
  const swap = plan.actions.find(a => a.type === 'swap');
  if (swap) assert.ok(swap.at < 60 || swap.at >= 120);
});
