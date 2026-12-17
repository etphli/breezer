// Run from the repository root with the parent of the optimization as the
// baseline. Pass another pre-optimization Git revision to override it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { event, storageBus } from './storage-bus.mjs';
import { installContextBackground } from '../../features/ai/extension/context-background.js';

const base = process.argv[2] || 'b2399026c60591b11538cbbfe1084fc0135dc987';
const pairs = 100, rounds = 41;
const tabs = Array.from({ length: 12 }, (_, id) =>
  ({ id, windowId: id, active: true, incognito: false, url: `https://docs.example.org/guide/${id}?page=2` }));

async function fixture(install, enabled, paced) {
  const bus = storageBus(), storage = bus.context('worker');
  const api = { storage, extension: { inIncognitoContext: false }, runtime: { onConnect: event() },
    tabs: { onActivated: event(), onUpdated: event(), async get(id) { return { ...tabs[id] }; } } };
  let reads = 0, checks = 0;
  const get = storage.local.get;
  storage.local.get = async key => { reads++; if (paced) await tick(); return get(key); };
  const service = install(api, { isPermitted: () => { checks++; return true; }, now: () => Date.UTC(2026, 9, 29) });
  await service.memory.view();
  if (enabled) await service.memory.configure({ enabled, sites: ['docs.example.org'] });
  return async () => {
    reads = checks = 0;
    const start = performance.now();
    for (let i = 0; i < pairs; i++) {
      const tab = tabs[i % tabs.length];
      api.tabs.onActivated.fire({ tabId: tab.id });
      api.tabs.onUpdated.fire(tab.id, { status: 'complete' }, tab);
      if (paced) await tick();
    }
    // First drain the activation views, then the observations they enqueue.
    await service.memory.view();
    const view = await service.memory.view();
    const ms = performance.now() - start;
    await bus.flush();
    assert.equal(view.enabled, enabled);
    assert.equal(view.habits[0]?.observations ?? 0, enabled ? 1 : 0);
    return { ms, reads: reads - 2, checks };
  };
}

const dir = await mkdtemp(join(tmpdir(), 'context-events-'));
try {
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const file of ['context-memory.js', 'context-background.js']) {
    await writeFile(join(dir, file), execFileSync('git', ['show', `${base}:features/ai/extension/${file}`]));
  }
  const before = await import(pathToFileURL(join(dir, 'context-background.js')));
  console.log(process.version, base, { pairs, rounds });
  for (const [enabled, paced] of [[false, false], [false, true], [true, true]]) {
    const run = await Promise.all([before.installContextBackground, installContextBackground].map(fn => fixture(fn, enabled, paced)));
    const samples = [[], []];
    for (let round = -5; round < rounds; round++) {
      for (const side of round % 2 ? [1, 0] : [0, 1]) {
        const result = await run[side]();
        if (round >= 0) samples[side].push(result);
      }
    }
    for (const [side, rows] of samples.entries()) {
      const { reads, checks } = rows[0];
      assert.ok(rows.every(row => row.reads === reads && row.checks === checks));
      assert.equal(reads, enabled ? 3 * pairs : side ? 0 : 2 * pairs);
      assert.equal(checks, enabled ? 4 * pairs : 0);
      rows.sort((a, b) => a.ms - b.ms);
      console.log({ enabled, paced, side: side ? 'after' : 'before', reads, checks,
        medianMs: rows[Math.floor(rounds / 2)].ms.toFixed(3), p95Ms: rows[Math.floor(rounds * .95)].ms.toFixed(3) });
    }
  }
} finally {
  await rm(dir, { recursive: true });
}
