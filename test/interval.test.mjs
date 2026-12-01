import test from 'node:test';
import assert from 'node:assert/strict';
import { add, clamp, intersect, scale, sub, width } from '../lib/interval.mjs';

test('区间加减保持保守闭区间语义', () => {
  assert.deepEqual(add([1, 2], [3, 5]), [4, 7]);
  assert.deepEqual(sub([10, 12], [3, 5]), [5, 9]);
  assert.deepEqual(scale([1, 2], -1), [-2, -1]);
  assert.deepEqual(clamp([-3, 9], 0, 5), [0, 5]);
  assert.equal(width([2, 7]), 5);
});

test('区间相交返回交，不相交返回 null 供矛盾登记', () => {
  assert.deepEqual(intersect([1, 4], [3, 6]), [3, 4]);
  assert.deepEqual(intersect([1, 2], [3, 4]), null);
});
