// 换盘/称重计划器。
// 站点两类诉求：
//   holdWindow  —— 保住即将关闭的瞬时窗口（该分钟内不允许换盘扰动）
//   fullWeigh   —— 为整场赶一趟独立称重（稳定称重 + 倒空确认，形成实测锚点）
// 短时大雨不宜频繁切换：只在容量与稳定期允许的时刻动作；
// 计划无法兼顾时，输出具体的不可消除盲区（时间区间 + 水量上界 + 成因）。

export class Planner {
  constructor(station) {
    this.station = station;
    this.rating = station.rating;
  }

  // requests: [{ type: 'holdWindow', span:[s,e] } | { type:'fullWeigh', by:tick }]
  plan(requests, { searchStepSec = 1, horizon = this.station.clock.storm[1] } = {}) {
    const holds = requests.filter(r => r.type === 'holdWindow');
    const weighReqs = requests.filter(r => r.type === 'fullWeigh');
    const actions = [];
    const blindZones = [];

    const inHeldWindow = tick =>
      holds.some(h => tick >= h.span[0] && tick < h.span[1]);

    // 1) 保住瞬时窗口：检查窗口内是否存在被迫换盘（容量将满），若有则记盲区而非扰动窗口。
    for (const h of holds) {
      const state = this.station.snapshotAt(h.span[1]);
      const active = state.tray.active;
      const cap = this.rating.trays[active];
      const fill = this._projectFill(active, h.span[0], h.span[1]);
      if (fill[1] > cap) {
        blindZones.push({
          kind: 'windowAtCapacity',
          span: [...h.span],
          tray: active,
          boundMl: this.rating.maxInflowMlPerSecond * (h.span[1] - h.span[0]),
          reason: `保住窗口 ${h.span[0]}-${h.span[1]} 期间托盘 ${active} 可能越容量 ${cap}ml，换盘会扰动瞬时窗口`,
        });
      }
      actions.push({ type: 'hold', span: [...h.span], feasible: !blindZones.some(b => b.span[0] === h.span[0]) });
    }

    // 2) 整场独立称重：在 by 之前寻找稳定称重时刻，并预留倒空确认。
    for (const req of weighReqs) {
      const by = req.by ?? horizon;
      const candidate = this._findWeighSlot(by, inHeldWindow, searchStepSec);
      if (candidate) {
        actions.push(candidate);
      } else {
        blindZones.push({
          kind: 'noWeighSlot',
          span: [0, by],
          boundMl: this.rating.maxInflowMlPerSecond * by,
          reason: `截止 tick ${by} 没有满足 ${this.rating.dryInSec} 秒稳定期且不扰动受保窗口的称重机会，整场缺少独立实测锚点`,
        });
      }
    }

    // 3) 容量驱动的预防性换盘：只在受保窗口之外安排。
    const swap = this._planCapacitySwap(horizon, inHeldWindow, searchStepSec);
    if (swap.action) actions.push(swap.action);
    blindZones.push(...swap.blindZones);

    return {
      feasible: blindZones.length === 0,
      actions: actions.sort((a, b) => (a.at ?? a.span[0]) - (b.at ?? b.span[0])),
      blindZones,
    };
  }

  _projectFill(tray, from, to) {
    const s = this.station.snapshotAt(to);
    const last = [...s.tray.weights].reverse().find(w => w.tray === tray);
    if (last && last.tick >= from) return last.reading;
    // 没有近期称重时，用进水上界投影。
    return [0, this.rating.maxInflowMlPerSecond * (to - s.tray.custodySince)];
  }

  _findWeighSlot(by, inHeldWindow, step) {
    const trays = this.station.trayModel;
    for (let t = this.rating.dryInSec; t <= by; t += step) {
      if (inHeldWindow(t)) continue;
      const snap = this.station.snapshotAt(Math.max(0, t - 1));
      const tray = snap.tray.active;
      if (!tray) continue;
      const check = trays.canWeighAt(tray, t);
      if (!check.ok) continue;
      const emptyTick = t + this.rating.dryInSec;
      if (emptyTick > by) continue;
      return {
        type: 'weigh',
        at: t,
        tray,
        emptyBy: emptyTick,
        note: `稳定称重后于 tick ${emptyTick} 前完成倒空确认，构成下一段已知起点`,
      };
    }
    return null;
  }

  _planCapacitySwap(horizon, inHeldWindow, step) {
    const blindZones = [];
    const trays = this.station.trayModel;
    const names = Object.keys(this.rating.trays);
    for (let t = 0; t <= horizon; t += step) {
      if (inHeldWindow(t)) continue;
      const snap = this.station.snapshotAt(t);
      const from = snap.tray.active;
      if (!from) continue;
      const cap = this.rating.trays[from];
      const fill = this._projectFill(from, snap.tray.custodySince, t);
      if (fill[1] <= cap) continue;
      const to = names.find(n => n !== from);
      if (!to) {
        blindZones.push({ kind: 'noSpareTray', span: [t, horizon], reason: '没有第二托盘可换' });
        break;
      }
      const check = trays.canSwapAt(from, to, t);
      if (!check.ok) {
        blindZones.push({
          kind: 'swapBlocked',
          span: [t, Math.min(horizon, t + this.rating.dryInSec)],
          boundMl: this.rating.maxInflowMlPerSecond * this.rating.dryInSec,
          reason: `需要换盘但被阻塞：${check.reason}`,
        });
        continue;
      }
      return {
        action: { type: 'swap', at: t, from, to, note: `托盘 ${from} 临近容量 ${cap}ml，换到 ${to}` },
        blindZones,
      };
    }
    return { action: null, blindZones };
  }
}
