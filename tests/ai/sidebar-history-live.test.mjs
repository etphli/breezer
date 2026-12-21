import test from 'node:test';
import assert from 'node:assert/strict';
import { findNode } from '../../features/ai/extension/workspace-store.js';
import { harness } from './workspace-activation-harness.mjs';

test('live pin undo and redo update the browser tab and rebind its fresh saved identity', async () => {
  const h = await harness(undefined, undefined, { boot: true });
  const tab = h.state.tabs.get(5);
  await h.context.pinTab(tab);
  const original = h.state.records[tab.id].e;
  assert.equal(findNode(h.state.store, original).node.url, tab.url);
  assert.equal((await h.api.tabs.get(tab.id)).pinned, true);
  await h.context.replaySidebar();
  assert.equal(findNode(h.state.store, original), null);
  assert.ok(!h.state.records[tab.id].e);
  assert.equal((await h.api.tabs.get(tab.id)).pinned, false);
  await h.context.replaySidebar(true);
  const restored = h.state.records[tab.id].e;
  assert.notEqual(restored, original);
  assert.equal(findNode(h.state.store, restored).node.url, tab.url);
  assert.equal((await h.api.tabs.get(tab.id)).pinned, true);
});

test('an old unpin toast cannot undo a later pin', async () => {
  const h = await harness(undefined, undefined, { boot: true });
  let undo;
  h.context.showToast = (_message, _label, action) => { undo = action; };
  await h.context.unpinEntry(findNode(h.state.store, 'v-chat').node, null);
  await h.context.pinTab(h.state.tabs.get(5));
  const current = structuredClone(h.state.store);
  await undo();
  assert.deepEqual(h.state.store, current);
});
