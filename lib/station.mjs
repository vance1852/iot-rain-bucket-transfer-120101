// 站点编排器：把翻斗、托盘、光学三股事实合成同一本账的派生视图。
// 每次重建都发布不可变新版本；晚到事实产生修订版，旧版雨强与修订原因一并保留。

import { Ledger, eventTime } from './ledger.mjs';
import { BucketModel } from './bucket.mjs';
import { TrayModel } from './trays.mjs';
import { OpticalModel } from './optical.mjs';
import { add, intersect, mid, sub } from './interval.mjs';

export class Station {
  constructor(rating, clock) {
    this.rating = rating;
    this.clock = clock;
    this.ledger = new Ledger();
    this.lastSeq = -1;
    this.findings = [];       // 最近一次重建发现的矛盾
    this.history = [];        // 历次矛盾留档（含设备状态）
    this.report = null;
  }

  ingest(record, meta) {
    const entry = this.ledger.append(record, meta);
    return entry;
  }

  ingestMany(records) {
    return records.map(r => this.ingest(r));
  }

  rebuild(reason) {
    const findings = [];
    const report = (finding) => findings.push({ ...finding });
    const ordered = this.ledger.timeline();

    const bucketModel = new BucketModel(this.rating, report);
    bucketModel.load(ordered);
    const trayModel = new TrayModel(this.rating, report);
    trayModel.load(ordered);
    const opticalModel = new OpticalModel(this.rating);
    opticalModel.load(ordered);

    this.bucketModel = bucketModel;
    this.trayModel = trayModel;
    this.opticalModel = opticalModel;


    const isFirstBuild = this.lastSeq === -1;
    const lateEntries = isFirstBuild
      ? []
      : this.ledger.entries.filter(e => e.seq > this.lastSeq && e.late);
    const autoReason = lateEntries.length
      ? `${reason ?? '晚到事实修订'}：${lateEntries.map(e => e.id).join(', ')}`
      : (reason ?? '首版重建');
    this.lastSeq = this.ledger.entries.length - 1;

    const windows = this.clock.windows.map(([s, e]) =>
      this._windowView(s, e, bucketModel, trayModel, opticalModel, report));
    this._detectSurges(windows);

    const total = this._totalView(bucketModel, trayModel);
    this._crossCheckWeights(bucketModel, trayModel, report);

    const blindZones = this._collectBlindZones(bucketModel, trayModel);

    this.findings = findings;
    if (findings.length) {
      this.history.push({ reason: autoReason, findings: findings.map(f => ({ ...f })) });
    }

    this.report = {
      reason: autoReason,
      windows,
      total,
      blindZones,
      findings: findings.map(f => ({ ...f })),
      lateEventIds: lateEntries.map(e => e.id),
    };

    const eventIds = this.ledger.entries.map(e => e.id);
    for (const w of windows) {
      this.ledger.publish(`window:${w.span[0]}`, {
        span: w.span,
        rate: w.rate,
        volume: w.volume,
        surge: w.surge,
        opticalDeRated: w.optical?.deRated ?? null,
      }, { reason: autoReason, basis: w.basis, eventIds });
    }
    this.ledger.publish('total', {
      span: this.clock.storm,
      total: total.total,
      proven: total.proven,
      unproven: total.unproven,
    }, { reason: autoReason, basis: total.basis, eventIds });

    return this.report;
  }

  _windowView(s, e, bucketModel, trayModel, opticalModel, report) {
    const volume = bucketModel.windowVolume(s, e);
    const seconds = e - s;
    const rate = [volume[0] / seconds, volume[1] / seconds];
    const optical = opticalModel.minuteAt(s);

    if (optical) {
      const joint = intersect(optical.volume, volume);
      if (joint === null) {
        Object.assign(optical, {
          deRated: true,
          deRateReason: '光学换算区间与翻斗机械量不相交，历史系数在雨强切换处失准，仅保留原始计数不作真值',
        });
        report({
          type: 'opticalConflict',
          span: [s, e],
          optical: optical.volume,
          mechanical: volume,
          detail: optical.deRateReason,
        });
      }
    }

    const deadZones = bucketModel.deadZones
      .filter(d => d.end !== null && d.end > s && d.start < e)
      .map(d => ({
        kind: 'tipDeadZone',
        number: d.number,
        span: [d.start, d.end],
        boundMl: this.rating.maxInflowMlPerSecond * (d.end - d.start),
      }));
    const trayNow = this.trayModel.session().stateAt(e);
    const gaps = trayNow.gaps
      .filter(g => (g.end ?? e) > s && g.start < e)
      .map(g => ({
        kind: 'trayGap',
        span: [g.start, g.end ?? e],
        open: g.end === null,
        boundMl: this.rating.maxInflowMlPerSecond * ((g.end ?? e) - g.start),
      }));

    // 窗口内由实测锚点证明的水量（锚点称量时刻落在窗口内）。
    const anchored = trayNow.anchors
      .filter(a => a.weightTick > s && a.weightTick <= e)
      .reduce((acc, a) => add(acc, a.reading), [0, 0]);

    return {
      span: [s, e],
      volume,
      rate,
      optical: optical ? {
        drops: optical.drops,
        volume: optical.volume,
        rate: optical.rate,
        deRated: optical.deRated,
        deRateReason: optical.deRateReason ?? null,
      } : null,
      deadZones,
      gaps,
      anchoredMl: anchored,
      surge: null,
      basis: ['bucket.tipStart', 'bucket.tipEnd', 'bucket.bucketTop', 'opt.drops', 'tray.*'],
    };
  }

  _detectSurges(windows) {
    for (let i = 1; i < windows.length; i++) {
      const prev = windows[i - 1];
      const cur = windows[i];
      // 严格区间分离才确认跃升：当前下界高于前窗上界。
      if (cur.rate[0] > prev.rate[1]) {
        cur.surge = {
          previousSpan: prev.span,
          jumpMlPerSec: [cur.rate[0] - prev.rate[1], cur.rate[1] - prev.rate[0]],
          midpointJump: mid(cur.rate) - mid(prev.rate),
        };
      }
    }
  }

  _totalView(bucketModel, trayModel) {
    const [s, e] = this.clock.storm;
    const endState = this.bucketModel.session().stateAt(e);
    const total = endState.caught;
    const trayState = this.trayModel.session().stateAt(e);

    // 实测对照证明：只有“称重 + 独立倒空确认”的锚点才算，且承接起点不早于整场起点。
    const valid = trayState.anchors.filter(a => (a.custodySince ?? s) >= s);
    const proven = valid.reduce((acc, a) => add(acc, a.reading), [0, 0]);
    const unproven = sub(total, proven).map(v => Math.max(0, v));

    return {
      span: [s, e],
      total,
      proven,
      unproven,
      anchors: valid.map(a => ({ ...a, reading: [...a.reading] })),
      pendingWeights: trayState.weights.filter(w => !w.anchor).map(w => ({
        tick: w.tick, tray: w.tray, reading: [...w.reading], stable: w.stable,
        reason: w.stable ? '等待独立倒空触点确认' : '稳定期不足或读取时托盘未就位',
      })),
      residualAtEnd: endState.residual,
      basis: valid.map(a => `weight@${a.weightTick}+empty@${a.emptyTick}(${a.tray})`),
    };
  }

  // 称重与转斗必须能在观测误差内同时成立；不能则保留矛盾与复查所需设备状态。
  _crossCheckWeights(bucketModel, trayModel, report) {
    const state = trayModel.session().stateAt(this.clock.storm[1]);
    for (const w of state.weights) {
      if (!w.stable || !w.activeAtRead || w.custodySince === null) continue;
      const bucketVol = bucketModel.windowVolume(w.custodySince, w.tick);
      // 空档与归属期取时间交集；称重时仍敞开的空档以称重时刻截断。
      const gapSec = state.gaps.reduce((acc, g) => {
        const lo = Math.max(g.start, w.custodySince);
        const hi = Math.min(g.end ?? w.tick, w.tick);
        return acc + Math.max(0, hi - lo);
      }, 0);
      const gapBound = this.rating.maxInflowMlPerSecond * gapSec;
      // 托盘空档会少接水，机械量扣除空档上界后再与称重取交。
      const expected = [bucketVol[0] - gapBound, bucketVol[1]];
      const joint = intersect(w.reading, expected);
      if (joint === null) {
        const bucketAtRead = bucketModel.session().stateAt(w.tick);
        report({
          type: 'weightTipContradiction',
          tick: w.tick,
          tray: w.tray,
          weightReading: [...w.reading],
          bucketCatchSinceSeat: bucketVol,
          gapSec,
          gapBoundMl: gapBound,
          detail: '称重与转斗在观测误差内不能同时成立，保留双方读数待复查',
          equipmentState: {
            custodySince: w.custodySince,
            bucketStarted: bucketAtRead.started,
            bucketEnded: bucketAtRead.ended,
            inDeadZone: bucketAtRead.inDead,
            residual: bucketAtRead.residual,
            activeTray: state.active,
            openGap: state.openGap,
          },
        });
      }
    }
  }

  _collectBlindZones(bucketModel, trayModel) {
    const [, e] = this.clock.storm;
    const zones = [];
    for (const d of bucketModel.deadZones.filter(d => d.end !== null)) {
      zones.push({
        kind: 'tipDeadZone',
        number: d.number,
        span: [d.start, d.end],
        boundMl: this.rating.maxInflowMlPerSecond * (d.end - d.start),
        reason: '翻转死区期间承接的水无法按斗归属，以进水上界封闭',
      });
    }
    const trayState = trayModel.session().stateAt(e);
    for (const g of trayState.gaps) {
      const end = g.end ?? e;
      zones.push({
        kind: 'trayGap',
        span: [g.start, end],
        open: g.end === null,
        boundMl: this.rating.maxInflowMlPerSecond * (end - g.start),
        reason: '交换命令已下但新托盘未就位，期间无称重承接',
      });
    }
    for (const o of trayState.overflows) {
      zones.push({
        kind: 'trayOverflow',
        span: [o.tick, o.tick],
        reason: `托盘 ${o.tray} 称重 ${o.value}ml 超出容量 ${o.cap}ml`,
      });
    }
    return zones;
  }

  snapshotAt(t) {
    return {
      t,
      bucket: this.bucketModel.session().stateAt(t),
      tray: this.trayModel.session().stateAt(t),
    };
  }

  revisions(key) {
    return this.ledger.revisions(key);
  }

  windowRevisions(startTick) {
    return this.ledger.revisions(`window:${startTick}`);
  }

  totalRevisions() {
    return this.ledger.revisions('total');
  }

  get latestEventTime() {
    return eventTime(this.ledger.entries[this.ledger.entries.length - 1].record);
  }
}
