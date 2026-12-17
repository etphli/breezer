import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './workspace-activation-harness.mjs';

async function setup(active, ids) {
  const { state, api, context } = await harness();
  const today = ids.map((id, index) => ({ id, index, url: 'https://example.test/' }));
  state.model = { pinned: [], today };
  state.tabs = new Map([[active, { id: active, active: true }]]);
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
    await context.closeTabs(ids);
    assert.deepEqual(calls, [...(expected ? [['activate', expected]] : []), ['remove', ids]]);
  }
});

test('clear Today keeps live pins or creates a replacement and preserves duplicate URLs for Undo', async () => {
  for (const pinned of [false, true]) {
    const { state, context, calls } = await setup(4, [4, 3]);
    if (pinned) state.model.pinned = [{ tab: { id: 1 } }, { tab: { id: 2 } }];
    let undo;
    context.showToast = (_, label, action) => { assert.equal(label, 'Undo'); undo = action; };
    context.restoreClosed = (items, space) => calls.push(['restore', Array.from(items, item => ({ ...item })), space]);
    await context.clearToday();
    undo();
    assert.deepEqual(calls, [pinned ? ['activate', 2] : ['create'], ['remove', [4, 3]],
      ['restore', state.model.today.map(({ url, index }) => ({ url, index })), state.activeSpaceId]]);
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
