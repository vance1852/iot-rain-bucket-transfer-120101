// 区间 [lo, hi] 的保守运算：所有重建结果都是闭区间，宁宽勿窄。

export function interval(lo, hi) {
  if (lo > hi) [lo, hi] = [hi, lo];
  return [Number(lo), Number(hi)];
}

export function add(a, b) {
  return [a[0] + b[0], a[1] + b[1]];
}

export function sub(a, b) {
  return [a[0] - b[1], a[1] - b[0]];
}

export function scale(a, k) {
  return k >= 0 ? [a[0] * k, a[1] * k] : [a[1] * k, a[0] * k];
}

// 交集；不相交时返回 null，调用方据此登记矛盾。
export function intersect(a, b) {
  const lo = Math.max(a[0], b[0]);
  const hi = Math.min(a[1], b[1]);
  return lo <= hi ? [lo, hi] : null;
}

export function clamp(a, lo, hi) {
  return [Math.max(lo, Math.min(hi, a[0])), Math.max(lo, Math.min(hi, a[1]))];
}

export function width(a) {
  return a[1] - a[0];
}

export function mid(a) {
  return (a[0] + a[1]) / 2;
}
