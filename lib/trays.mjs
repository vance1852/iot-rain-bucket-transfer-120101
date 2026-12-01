// 称重托盘模型。
// 归属规则：转移命令不改变接水归属；只有新托盘实际就位（seat）后才承接水。
// 称重读取需要 dryInSec 秒稳定期；只有读到重量且随后由独立触点确认倒空（empty），
// 这次称重才能成为后续段落的已知起点（实测锚点）。
// 短稳时的重量包括该托盘已承接的全部水；读数带 weightErrorMl 观测误差。

import { intersect, sub } from './interval.mjs';

export class TrayModel {
  constructor(rating, reportContradiction) {
    this.rating = rating;
    this.trayCap = rating.trays;
    this.weightError = rating.weightErrorMl;
    this.dryInSec = rating.dryInSec;
    this.maxInflow = rating.maxInflowMlPerSecond;
    this.report = reportContradiction;
    this.events = [];
    this.cursor = -1;
    this._reset();
  }

  _reset() {
    this.t = 0;
    this.baseline = {};       // tray -> 最后一次 empty 确认后的零起点
    this.weights = [];
    this.anchors = [];
    this.gaps = [];           // 无托盘就位的承接空档
    this.overflows = [];
    this.active = null;
    this.custodySince = 0;
    this.swapRequest = null;
    this.pendingEmpties = new Map();
  }

  load(events) {
    this.events = events.filter(e => e.record.device === 'tray');
    this._reset();
    for (const rec of this.events.map(e => e.record)) this._apply(rec);
  }

  // 查询与推进状态解耦：每次取态开独立游标会话。
  session() {
    const fresh = new TrayModel(this.rating, this.report);
    fresh.events = this.events;
    fresh._reset();
    return fresh;
  }

  _nextTime() {
    return this.events[this.cursor + 1].record.tick;
  }

  _advance(to) {
    while (this.cursor + 1 < this.events.length && this._nextTime() <= to) {
      this._apply(this.events[++this.cursor].record);
    }
    this.t = to;
  }

  _openGap(start) {
    if (!this.gaps.some(g => g.end === null)) this.gaps.push({ start, end: null });
  }

  _closeGap(end) {
    for (const g of this.gaps) if (g.end === null) g.end = end;
  }

  _apply(rec) {
    this.t = rec.tick;
    if (rec.kind === 'empty') {
      // 独立倒空触点：确认托盘归零，并把待确认称重升级为实测锚点。
      this.baseline[rec.tray] = rec.tick;
      const pending = this.pendingEmpties.get(rec.tray);
      if (pending) {
        const w = this.weights.find(x => x.tick === pending && x.tray === rec.tray);
        if (w) {
          w.emptyTick = rec.tick;
          w.anchor = true;
          this.anchors.push(this._anchorFrom(w, rec.tick));
        }
        this.pendingEmpties.delete(rec.tray);
      }
      return;
    }

    if (rec.kind === 'seat') {
      if (this.active && this.active !== rec.tray) {
        // 旧托盘离开排水支路 → 空档结束于新托盘就位瞬间。
        this._closeGap(rec.tick);
      } else if (!this.active) {
        this._closeGap(rec.tick);
      }
      this.active = rec.tray;
      this.custodySince = rec.tick;
      this.swapRequest = null;
      return;
    }

    if (rec.kind === 'requestSwap') {
      // 仅登记意图，归属不变；旧托盘在新托盘就位前继续承接。
      this.swapRequest = { from: rec.from, to: rec.to, tick: rec.tick };
      if (this.active === rec.from) this._openGap(rec.tick);
      return;
    }

    if (rec.kind === 'weight') {
      const stable = this._isStable(rec);
      const reading = [rec.ml - this.weightError, rec.ml + this.weightError];
      const cap = this.trayCap[rec.tray];
      const overflow = cap !== undefined && rec.ml > cap;
      const w = {
        tick: rec.tick,
        tray: rec.tray,
        value: rec.ml,
        reading,
        stable,
        activeAtRead: this.active === rec.tray,
        custodySince: this.active === rec.tray ? this.custodySince : null,
        anchor: false,
        emptyTick: null,
      };
      this.weights.push(w);
      if (overflow) {
        this.overflows.push({ tick: rec.tick, tray: rec.tray, value: rec.ml, cap });
        this.report?.({ type: 'trayOverflow', record: rec, detail: `称重 ${rec.ml}ml 超过托盘 ${rec.tray} 容量 ${cap}ml` });
      }
      if (stable) this.pendingEmpties.set(rec.tray, rec.tick);
      return;
    }
  }

  // 稳定期：该托盘在 dryInSec 内没有换位，且称重期间没有正在进行的交换。
  _isStable(rec) {
    if (this.active !== rec.tray) return false;
    if (rec.tick - this.custodySince < this.dryInSec) return false;
    if (this.swapRequest && this.swapRequest.to === rec.tray) return false;
    return true;
  }

  _anchorFrom(w, emptyTick) {
    const baseTick = this.baseline[w.tray];
    return {
      tray: w.tray,
      weightTick: w.tick,
      emptyTick,
      baselineTick: baseTick ?? null,
      custodySince: w.custodySince,
      reading: [...w.reading],
    };
  }

  stateAt(t) {
    this._advance(t);
    const openGap = this.gaps.find(g => g.end === null);
    return {
      t,
      active: this.active,
      custodySince: this.custodySince,
      baseline: { ...this.baseline },
      weights: this.weights.map(w => ({ ...w, reading: [...w.reading] })),
      anchors: this.anchors.map(a => ({ ...a, reading: [...a.reading] })),
      gaps: this.gaps.map(g => ({ ...g })),
      openGap: openGap ? { ...openGap } : null,
      overflows: this.overflows.map(o => ({ ...o })),
      swapRequest: this.swapRequest ? { ...this.swapRequest } : null,
    };
  }

  // 某托盘在 [start,end] 归属期内的承接量：优先实测锚点差值，否则给进水上界宽包络。
  catchRange(tray, start, end) {
    const s = this.session().stateAt(end);
    const wEnd = [...s.weights].reverse().find(w => w.tray === tray && w.tick <= end && w.activeAtRead);
    const wStart = [...s.weights].reverse().find(w => w.tray === tray && w.tick <= start && w.activeAtRead);
    if (wEnd && wStart && wEnd.tick > wStart.tick) {
      const joint = intersect(sub(wEnd.reading, wStart.reading), [0, Infinity]);
      if (joint) return joint;
    }
    return [0, this.maxInflow * (end - start)];
  }

  // 计划器使用：该时刻能否对指定托盘取一次稳定称重。
  canWeighAt(tray, t) {
    const s = this.session().stateAt(Math.max(0, t - 1));
    if (s.active !== tray) return { ok: false, reason: '托盘未就位' };
    if (t - s.custodySince < this.dryInSec) return { ok: false, reason: `就位不足 ${this.dryInSec} 秒稳定期` };
    if (s.swapRequest) return { ok: false, reason: '交换流程进行中' };
    const last = [...s.weights].reverse().find(w => w.tray === tray);
    if (last && t - last.tick < this.dryInSec) return { ok: false, reason: '距上次称重不足稳定期' };
    return { ok: true };
  }

  // 计划器使用：该时刻能否发起交换而不产生不可接受的空档扰动。
  canSwapAt(from, to, t, { maxGapSec = Infinity } = {}) {
    const s = this.session().stateAt(Math.max(0, t - 1));
    if (s.active !== from) return { ok: false, reason: `当前承接托盘不是 ${from}` };
    if (s.openGap) return { ok: false, reason: '已有未闭合的交换空档' };
    if (this.trayCap[to] === undefined) return { ok: false, reason: `目标托盘 ${to} 不存在` };
    if (maxGapSec !== Infinity && this.maxInflow * maxGapSec <= 0) return { ok: false, reason: '空档会产生不可消除盲区' };
    return { ok: true, maxGapBoundMl: this.maxInflow * (maxGapSec === Infinity ? 0 : maxGapSec) };
  }
}
