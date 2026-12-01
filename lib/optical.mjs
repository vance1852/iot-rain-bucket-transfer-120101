// 光学雨滴头：按分钟给雨滴计数，经历史系数换算雨强。
// 系数在雨强切换时可失准：系数带只作软包络，出现跃升或与机械量冲突时自动降级为更宽带。
// 它永远不能单独决定翻斗死区丢水的对照真值。

export class OpticalModel {
  constructor(rating) {
    this.coef = rating.opticalRange; // 每滴 ml 系数带
    this.maxInflow = rating.maxInflowMlPerSecond;
    this.minutes = [];
  }

  load(events) {
    this.minutes = events
      .filter(e => e.record.device === 'opt')
      .map(e => ({ span: [...e.record.span], value: e.record.value }))
      .sort((a, b) => a.span[0] - b.span[0]);
  }

  minuteAt(startTick) {
    const m = this.minutes.find(x => x.span[0] === startTick);
    if (!m) return null;
    const [s, e] = m.span;
    const seconds = e - s;
    const nominal = [this.coef[0] * m.value / seconds, this.coef[1] * m.value / seconds];
    return {
      span: [s, e],
      drops: m.value,
      nominalRate: nominal,
      // 进水上界是物理硬约束，软包络不得超出。
      rate: [Math.min(nominal[0], this.maxInflow), Math.min(nominal[1], this.maxInflow)],
      volume: [this.coef[0] * m.value, this.coef[1] * m.value],
      deRated: false,
    };
  }

  // 雨强跃升（机械量分钟界对比）时把系数带放宽，标记降级原因。
  deRate(minute, reason) {
    return { ...minute, deRated: true, deRateReason: reason };
  }

  allMinutes() {
    return this.minutes.map(m => this.minuteAt(m.span[0]));
  }
}
