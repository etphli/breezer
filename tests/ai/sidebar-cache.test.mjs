import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabPlacement } from '../../features/ai/extension/tab-placement.js';

test('replacement churn releases retired visit ranks and opener overrides', () => {
  const listeners = [];
  const tabs = { onReplaced: { addListener: listener => listeners.push(listener) } };
  const source = { id: 1, windowId: 7, index: 0 };
  const neighbor = { id: 2, windowId: 7, index: 2 };
  const state = { tabs: new Map([[1, source], [2, neighbor]]), store: { prefs: { belowCurrent: true } } };
  const placement = createTabPlacement({ state, tabs });
  placement.activated(1);
  placement.activated(2);
  let staleRanks = 0, staleOrigins = 0;
  for (let id = 3; id < 1003; ++id) {
    const child = { id, windowId: 7, index: 1, openerTabId: 1 };
    state.tabs.set(id, child);
    placement.created(child);
    placement.activated(id);
    for (const listener of listeners) listener(id + 1, id);
    state.tabs.delete(id);
    if (placement.visitRank(id)) staleRanks++;
    // Probe the remembered origin without supplying a native opener.
    const retired = { id };
    if (placement.successor([source, retired, neighbor], retired, [id]) === source) staleOrigins++;
  }
  assert.deepEqual({ staleRanks, staleOrigins }, { staleRanks: 0, staleOrigins: 0 });
  assert.deepEqual([placement.visitRank(1), placement.visitRank(2)], [1, 2]);
});

test('a late create response cannot repopulate a detached child’s origin', async () => {
  const source = { id: 1, index: 0, windowId: 7 };
  const child = { id: 2, index: 1, windowId: 7 };
  const neighbor = { id: 3, index: 2, windowId: 7 };
  const visible = [source, child, neighbor];
  const state = { tabs: new Map(visible.map(tab => [tab.id, tab])), store: { prefs: { belowCurrent: true } } };
  const placement = createTabPlacement({ state, activeTab: () => source, createTab: async () => child });
  const pending = placement.newTab();
  placement.forget(2);
  state.tabs.delete(2);
  await pending;
  state.tabs.set(2, child);
  assert.equal(placement.successor(visible, child, [2]).id, 3);
});

test('native close fallback still expires against the injected clock', () => {
  const today = [1, 2, 3].map(id => ({ id, active: id === 1 }));
  const state = { tabs: new Map(today.map(tab => [tab.id, tab])), model: { pinned: [], today },
    store: { prefs: {} }, activeSpaceId: 'work' };
  const calls = [];
  let time = 100;
  const placement = createTabPlacement({ state, now: () => time, activate: id => calls.push(id) });
  placement.removed(1, { isWindowClosing: false });
  assert.equal(state.closeFallback.until, 900);
  time = 900;
  placement.activated(3, null, 'work');
  assert.deepEqual(calls, []);
});
