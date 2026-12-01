// 只追加的事件台账：所有设备事实进入同一本账，禁止就地改写。
// 到达顺序与观测时间顺序分开保存；晚到记录只触发新版本，不覆盖旧发布。

const KIND_RANK = {
  empty: 0,
  seat: 1,
  requestSwap: 2,
  tipStart: 3,
  bucketTop: 4,
  weight: 5,
  tipEnd: 6,
  drops: 7,
};

const REQUIRED = {
  seat: ['tray'],
  requestSwap: ['from', 'to'],
  weight: ['tray', 'ml'],
  empty: ['tray'],
  tipStart: ['number'],
  tipEnd: ['number'],
  bucketTop: ['ml'],
  drops: ['span', 'value'],
};

export function eventTime(record) {
  return record.device === 'opt' ? record.span[0] : record.tick;
}

function validate(record) {
  if (!record || typeof record !== 'object' || typeof record.device !== 'string') {
    throw new Error('记录缺少 device');
  }
  const { device, kind } = record;
  if (typeof kind !== 'string') throw new Error('记录缺少 kind');
  for (const field of REQUIRED[kind] ?? []) {
    if (record[field] === undefined) throw new Error(`${device}/${kind} 缺少字段 ${field}`);
  }
  if (device === 'opt') {
    if (!Array.isArray(record.span) || record.span.length !== 2) throw new Error('drops 需要 span 区间');
  } else if (!Number.isFinite(record.tick)) {
    throw new Error(`${device}/${kind} 缺少 tick`);
  }
}

// 同一事件的确定性身份，便于重放去重。
export function eventId(record, seq) {
  const tail = record.device === 'opt'
    ? `span=${record.span.join('-')}`
    : `tick=${record.tick}`;
  return `${record.device}:${record.kind}:${tail}:${record.number ?? record.tray ?? record.value ?? ''}:${seq}`;
}

export class Ledger {
  constructor() {
    this.entries = [];
    this.highWater = -Infinity;
    this.versions = new Map(); // 估计键 -> 不可变版本数组
    this.contradictions = [];
  }

  append(record, meta = {}) {
    validate(record);
    const seq = this.entries.length;
    const t = eventTime(record);
    const late = this.entries.length > 0 && t < this.highWater;
    const entry = {
      id: eventId(record, seq),
      seq,
      arrivedAt: meta.arrivedAt ?? seq,
      late,
      record,
    };
    this.entries.push(entry);
    if (t > this.highWater) this.highWater = t;
    return entry;
  }

  // 观测时间顺序（同分按现场因果次序），重放重建只依赖它。
  timeline() {
    return [...this.entries].sort((a, b) => {
      const ta = eventTime(a.record);
      const tb = eventTime(b.record);
      if (ta !== tb) return ta - tb;
      const ra = KIND_RANK[a.record.kind] ?? 99;
      const rb = KIND_RANK[b.record.kind] ?? 99;
      if (ra !== rb) return ra - rb;
      return a.seq - b.seq;
    });
  }

  // 发布一版估计。历史版本永不删除，reason 记录修订原因。
  publish(key, payload, { reason = '首版', basis = [], eventIds = [] } = {}) {
    const list = this.versions.get(key) ?? [];
    const version = {
      version: list.length + 1,
      reason,
      basis,
      eventIds,
      ...payload,
    };
    list.push(version);
    this.versions.set(key, list);
    return version;
  }

  revisions(key) {
    return this.versions.get(key) ? [...this.versions.get(key)] : [];
  }

  latest(key) {
    const list = this.versions.get(key);
    return list ? list[list.length - 1] : undefined;
  }

  reportContradiction(c) {
    this.contradictions.push({ id: `contra-${this.contradictions.length + 1}`, ...c });
  }
}
