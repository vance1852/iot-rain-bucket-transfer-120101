// 翻斗重建：斗内残水用闭区间 r=[lo,hi] 传播。
// 守恒关系（任何时刻成立，死区也不例外）：
//   累计承接 B(t) = bucketMl * 已开始翻转次数 + r(t)
// 已翻出 = bucketMl * 已归位次数；死区中的翻转只开始未归位，水尚未确认翻出。
// 斗缘电极 bucketTop 给残水区间，与传播区间取交；不相交即设备矛盾，保留不合并。

import { add, clamp, intersect, sub } from './interval.mjs';

export class BucketModel {
  constructor(rating, reportContradiction) {
    this.rating = rating;
    this.bucketMl = rating.bucketMl;
    this.maxInflow = rating.maxInflowMlPerSecond;
    this.report = reportContradiction;
    this.events = [];
    this.cursor = -1;
    this._reset();
  }

  _reset() {
    this.t = 0;
    this.r = [0, 0];           // 斗内未翻出残水
    this.started = 0;          // 已开始的翻转次数
    this.ended = 0;            // 已归位的翻转次数
    this.inDead = false;       // 是否处在翻转死区
    this.deadZones = [];       // {start,end|null,lossRange}
    this.openTip = null;       // 未归位翻转
    this.rimConflicts = [];
  }

  load(events) {
    this.events = events.filter(e => e.record.device === 'bucket');
    this._reset();
    this._advance(this.events.length ? this._lastTick() : 0);
  }

  // 查询与推进状态解耦：每次取态开独立游标会话，调用方的查询时刻不必单调。
  session() {
    const fresh = new BucketModel(this.rating, this.report);
    fresh.events = this.events;
    fresh._reset();
    return fresh;
  }

  _advance(to) {
    while (this.cursor + 1 < this.events.length && this._nextTime() <= to) {
      this._stepTo(this._nextTime());
      this._apply(this.events[++this.cursor].record);
    }
    this._stepTo(to);
  }

  _nextTime() {
    return this.events[this.cursor + 1].record.tick;
  }

  // 无事件区间：进水上界 maxInflow 只能放大残水区间上界。
  // 死区中斗正在翻转、残水已归零，期间承接的水进盲区账，不回灌残水。
  _stepTo(to) {
    if (to < this.t) throw new Error('重建只能按时间正向推进');
    if (!this.inDead) {
      this.r[1] = Math.min(this.bucketMl, this.r[1] + this.maxInflow * (to - this.t));
    }
    this.t = to;
  }

  _apply(rec) {
    if (rec.kind === 'tipStart') {
      // 翻转开始：一整斗水从斗内移到“待确认翻出”，残水归零，死区打开。
      this.started += 1;
      this.r = [0, 0];
      this.inDead = true;
      this.openTip = { number: rec.number, start: rec.tick };
      this.deadZones.push({ start: rec.tick, end: null, number: rec.number, lossRange: [0, 0] });
    } else if (rec.kind === 'tipEnd') {
      if (this.inDead) {
        const dz = this.deadZones[this.deadZones.length - 1];
        dz.end = rec.tick;
        // 死区期间承接但无法归属的水量：以进水上界封闭为可证明盲区。
        dz.lossRange = [0, this.maxInflow * (rec.tick - dz.start)];
      } else if (this.report) {
        this.report({ type: 'orphanTipEnd', record: rec, detail: '归位事件没有对应的翻转开始' });
      }
      this.ended += 1;
      this.inDead = false;
      this.openTip = null;
    } else if (rec.kind === 'bucketTop') {
      const rim = rec.ml;
      const joint = intersect(this.r, rim);
      if (joint === null) {
        // 斗缘读回与残水传播不能同时成立：保留矛盾，不强行取交。
        this.rimConflicts.push({ tick: rec.tick, propagated: [...this.r], rim: [...rim] });
        this.report?.({
          type: 'rimConflict',
          record: rec,
          detail: '斗缘读回与残水传播区间不相交',
          propagated: [...this.r],
          rim: [...rim],
        });
      } else {
        this.r = joint;
      }
    }
  }

  stateAt(t) {
    this._advance(t);
    const caught = add([this.bucketMl * this.started, this.bucketMl * this.started], this.r);
    const dumped = [this.bucketMl * this.ended, this.bucketMl * this.ended];
    return {
      t,
      residual: [...this.r],
      started: this.started,
      ended: this.ended,
      inDead: this.inDead,
      caught,
      dumped,
      // 已开始但未归位：观测边界上的悬空水量。
      pending: this.inDead ? [this.bucketMl, this.bucketMl] : [0, 0],
    };
  }

  // 窗口承接量 = 两端累计承接之差，负区间夹零（观测延迟下允许边界抖动）。
  windowVolume(start, end) {
    const session = this.session();
    const before = session.stateAt(start).caught;
    const after = session.stateAt(end).caught;
    return clamp(sub(after, before), 0, this.maxInflow * (end - start));
  }

  _lastTick() {
    return this.events[this.events.length - 1].record.tick;
  }
}
