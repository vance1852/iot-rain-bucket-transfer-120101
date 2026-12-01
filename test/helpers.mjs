import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Station } from '../lib/station.mjs';

export const RATING = {
  bucketMl: 12,
  weightErrorMl: 1,
  dryInSec: 8,
  trays: { C: 52, D: 32 },
  maxInflowMlPerSecond: 2,
  opticalRange: [0.7, 1.5],
};

export const CLOCK = { windows: [[0, 60], [60, 120], [120, 180]], storm: [0, 180] };

export function makeStation(rating = RATING, clock = CLOCK) {
  return new Station(structuredClone(rating), structuredClone(clock));
}

export async function fixtureRecords() {
  return JSON.parse(await readFile(join('fixtures', 'records.json'), 'utf8'));
}

export async function fixtureStation() {
  const data = await fixtureRecords();
  const station = new Station(data.rating, data.clock);
  station.ingestMany(data.events);
  return { station, report: station.rebuild('测试基线重建'), data };
}

export async function getJson(base, path) {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
}

export async function postJson(base, path, payload) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}
