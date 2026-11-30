import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("翻转死区、换盘触点和分钟边界重叠。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.ok(records.events[2].tick < 60 && records.events[6].tick > 60);
  assert.ok(records.events[5].tick > 60 && records.events[5].tick < records.events[6].tick);
  assert.equal(records.events[7].tray,records.events[0].tray);
});
