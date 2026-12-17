#!/usr/bin/env node
// Compare two workspace-store modules with identical unassigned Chromium pins.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { defaultStore, reconcileWindowTabs } from '../features/ai/extension/workspace-store.js';

if (!process.argv[2]) {
  console.error('Usage: node script/benchmark_pin_restore.mjs /path/to/baseline.mjs');
  process.exit(2);
}
const baseline = await import(pathToFileURL(process.argv[2]).href);
const restore = [baseline.reconcileWindowTabs, reconcileWindowTabs];
const url = i => `https://example.test/watch?v=${i}`;

function measure(size, changed) {
  const store = defaultStore();
  const pins = Array.from({ length: size }, (_, i) => ({ kind: 'entry', id: 'e' + i, url: url(i) }));
  store.spaces[0].pinned = pins;
  const tabs = pins.map((pin, i) => ({
    id: i + 1, pinned: true, url: i < size - changed ? pin.url : url(i + size),
  }));
  const samples = [[], []];
  for (let round = 0; round < 25; round++) {
    const results = [];
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      const args = { store, tabs, session: 'new', members: { tabs: {} } };
      const start = performance.now();
      results[index] = restore[index](args);
      if (round >= 4) samples[index].push(performance.now() - start);
    }
    assert.deepEqual(results[1], results[0]);
  }
  const [before, after] = samples.map(times => times.sort((a, b) => a - b)[10]);
  return { size, changed, beforeMs: before.toFixed(3), afterMs: after.toFixed(3), speedup: (before / after).toFixed(2) };
}

console.table([100, 500, 1000, 2000].flatMap(size =>
  [0, size / 2, size].map(changed => measure(size, changed))));
