import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './workspace-activation-harness.mjs';

async function setup(active, ids) {
  const { state, api, context } = await harness();
  const today = ids.map((id, index) => ({ id, index, url: 'https://example.test/' }));
  state.model = { pinned: [], today };
  state.tabs = new Map(today.map(tab => [tab.id, tab]));
  state.tabs.set(active, { id: active, active: true });
  const calls = [];
  context.activate = async id => calls.push(['activate', id]);
  context.createTab = async () => calls.push(['create']);
  api.tabs.remove = async ids => calls.push(['remove', [...ids]]);
  return { state, context, calls };
}

test('close chooses the next survivor, then the previous, in sidebar order', async () => {
  for (const [active, ids, expected] of [
    [4, [5, 4, 3], 6], [6, [6, 5], 4], [3, [3], 4],
    [99, [99, 1], 2], [4, [6, 3], null],
  ]) {
    const { state, context, calls } = await setup(active, [3, 4, 5, 6]);
    state.model.pinned = [{ kind: 'folder', children: [{ tab: { id: 1 } }, { tab: { id: 2 } }] }];
    for (const { tab } of state.model.pinned[0].children) state.tabs.set(tab.id, tab);
    await context.closeTabs(ids);
    assert.deepEqual(calls, [...(expected ? [['activate', expected]] : []), ['remove', ids]]);
  }
});

test('closing all Today tabs keeps live pins or creates a replacement', async () => {
  for (const pinned of [false, true]) {
    const { state, context, calls } = await setup(4, [4, 3]);
    if (pinned) state.model.pinned = [{ tab: { id: 1 } }, { tab: { id: 2 } }];
    for (const { tab } of state.model.pinned) state.tabs.set(tab.id, tab);
    await context.closeTabs([4, 3]);
    assert.deepEqual(calls, [pinned ? ['activate', 2] : ['create'], ['remove', [4, 3]]]);
  }
});

test('bulk close honors recent focus and below-current opener before adjacency', async () => {
  for (const belowCurrent of [false, true]) {
    const { state, context, calls } = await setup(4, [1, 2, 3, 4, 5, 6]);
    Object.assign(state.store.prefs, { belowCurrent, closeSuccessor: 'recent' });
    for (const tab of state.model.today) {
      state.tabs.set(tab.id, { ...tab, active: tab.id === 4, openerTabId: 1, lastAccessed: tab.id === 2 ? 999 : 100 });
    }
    await context.closeTabs([3, 4]);
    assert.deepEqual(calls, [['activate', belowCurrent ? 1 : 2], ['remove', [3, 4]]]);
  }
});

test('closing other tabs reads the removal list only linearly', async () => {
  const ids = Array.from({ length: 256 }, (_, i) => i + 1);
  const { context, calls } = await setup(1, ids);
  const closing = ids.slice(0, -1);
  let reads = 0;
  await context.closeTabs(new Proxy(closing, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  }));
  assert.deepEqual(calls, [['activate', 256], ['remove', closing]]);
  assert.ok(reads <= 4 * ids.length, `read ${reads} IDs for ${ids.length} tabs`);
});

test('close skips neighbors removed before the sidebar redraws', async () => {
  const { state, context, calls } = await setup(2, [1, 2, 3, 4]);
  state.tabs.delete(3);
  await context.closeTabs([2]);
  assert.deepEqual(calls, [['activate', 4], ['remove', [2]]]);
});
