import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { advanceTabCost, installTabCostMonitor, respondToTabCost } from '../../features/ai/extension/tab-cost.js';

const key = 'breezer.tabCost.enabled';
const state = 'breezer.tabCost.samples';
const alarm = 'breezer-tab-cost';
const tab = { id: 1, windowId: 7, url: 'https://secret.test/private', title: 'Private page' };
const cpu = { tabId: 1, intervalId: 'document', cpuPercent: 42 };
const event = () => {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) };
};
function storage() {
  const data = {}, onChanged = event();
  return { data, onChanged, get: async () => data, async set(values) {
    Object.assign(data, values);
    onChanged.emit(Object.fromEntries(Object.entries(values).map(([k, newValue]) => [k, { newValue }])));
  }, async remove(keys) { for (const k of keys) delete data[k]; } };
}
function fixture() {
  let now = 0;
  const calls = [], discards = [], alarms = new Set();
  const api = {
    runtime: { onStartup: event(), onInstalled: event() },
    alarms: { onAlarm: event(), get: async name => alarms.has(name), create: async name => alarms.add(name),
      clear: async name => alarms.delete(name) },
    storage: { local: storage(), session: storage() },
    tabs: { query: async () => [tab], get: async () => tab,
      discard: async id => { discards.push(id); return { discarded: true }; } },
    breezerPrivate: { async getTabCpu(ids, validate) {
      calls.push([ids, validate]);
      return ids.map(tabId => ({ ...cpu, tabId }));
    } },
  };
  const monitor = installTabCostMonitor(api, () => now);
  const tick = async () => { now += 60_000; api.alarms.onAlarm.emit({ name: alarm }); await monitor.settled(); };
  const enable = async value => { await api.storage.local.set({ [key]: value }); await monitor.settled(); };
  return { api, calls, discards, alarms, tick, enable, monitor, data: api.storage.session.data };
}

test('requires consecutive hot intervals for the same exclusive hidden document', () => {
  const first = advanceTabCost(null, [tab], [cpu], 0);
  const second = advanceTabCost(first, [tab], [cpu], 60_000);
  assert.equal(second.rows[0].streak, 2);
  assert.equal(advanceTabCost(second, [tab], [cpu], 120_000).rows[0].streak, 3);
  for (const patch of [{ shared: true }, { cpuPercent: 24.99 }, { cpuPercent: NaN }, { intervalId: '' }]) {
    assert.deepEqual(advanceTabCost(second, [tab], [{ ...cpu, ...patch }], 120_000).rows, []);
  }
  assert.deepEqual(advanceTabCost(second, [tab], [], 120_000).rows, []);
  for (const [patch, at] of [[{ intervalId: 'new' }, 120_000], [{}, 151_000], [{}, 59_999]]) {
    assert.equal(advanceTabCost(second, [tab], [{ ...cpu, ...patch }], at).rows[0].streak, 1);
  }
});

test('off by default, bounded rotating batches, no page metadata or automatic discard, disable clears session', async () => {
  const { api, calls, discards, alarms, tick, enable, data } = fixture();
  await tick();
  assert.equal(alarms.size, 0);
  assert.deepEqual(calls.splice(0), [[[], false]]);
  await enable(true);
  assert.ok(alarms.has(alarm));
  api.tabs.query = async () => Array.from({ length: 500 }, (_, i) => ({ ...tab, id: i + 1 }));
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(calls.map(([ids]) => [ids.length, ids[0]]), [[32,1],[32,1],[32,1],[32,1],[32,33]]);
  assert.doesNotMatch(JSON.stringify(data), /secret|Private|url|title/);
  assert.deepEqual(discards, []);
  await enable(false);
  assert.deepEqual(calls.at(-1), [[], false]);
  assert.deepEqual(data, {});
  assert.equal(alarms.size, 0);
});

test('sleep and keep require a current warning, valid native interval and live safe tab', async () => {
  const { api, tick, enable, discards, data } = fixture();
  await enable(true);
  await tick(); await tick(); await tick();
  const row = data[state].rows[0];
  const sleep = () => respondToTabCost(api, row, 'sleep', 180_000);
  assert.equal(await respondToTabCost(api, row, 'sleep', 271_000), false);
  for (const patch of [{ active: true }, { pinned: true }, { incognito: true }, { audible: true },
    { discarded: true }, { capturing: true }, { autoDiscardable: false }, { windowId: 8 },
    { splitViewId: 0 }, { hasUnsavedChanges: true }, { status: 'loading' }, { pendingUrl: 'https://new.test' }]) {
    api.tabs.get = async () => ({ ...tab, ...patch });
    assert.equal(await sleep(), false);
  }
  api.tabs.get = async () => tab;
  const native = api.breezerPrivate.getTabCpu;
  for (const response of [[], [{ ...cpu, shared: true }], [{ ...cpu, intervalId: 'changed' }]]) {
    api.breezerPrivate.getTabCpu = async () => response;
    assert.equal(await sleep(), false);
  }
  api.breezerPrivate.getTabCpu = native;
  assert.deepEqual(discards, []);
  assert.equal(await sleep(), true);
  assert.deepEqual(discards, [1]);
  assert.equal(await respondToTabCost(api, row, 'keep', 180_000), true);
  assert.equal(await sleep(), false);
  await tick();
  assert.deepEqual(data[state].rows, []);
});

test('native CPU route invalidates transient sharing and avoids memory dumps, titles and PIDs in responses', async () => {
  const source = await readFile(new URL('../../features/workspace/native/chrome/browser/extensions/api/breezer_private/browser_stats_api.cc', import.meta.url), 'utf8');
  const cpuSource = source.slice(source.indexOf('class CpuIntervals'), source.indexOf('BreezerPrivateGetBrowserStatsFunction::RunFunction'));
  for (const check of ['GetFrameNodes().size() != 1', 'GetWorkerNodes().empty()', 'OnFrameNodeAdded',
    'OnWorkerNodeAdded', 'HadUserEdits()', 'UsesWebRTC()', 'HasPictureInPicture()', 'GetLastActiveTimeTicks()', 'AsRenderFrameHostIfValid()', 'GetCumulativeCPUUsage()',
    'PostTaskAndReplyWithResult', 'IsRegularProfile()', 'GetBrowserContext() != profile', 'intervals->Lookup(contents, false)']) {
    assert.ok(cpuSource.includes(check), check);
  }
  assert.doesNotMatch(cpuSource, /GetTitle|RequestPrivateMemoryFootprint|ReadSystemMemory|Set\("(pid|url|title)"/i);
});
