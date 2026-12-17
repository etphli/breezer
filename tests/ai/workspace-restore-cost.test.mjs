import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultStore, reconcileWindowTabs, WorkspaceStore, MEMBERS_KEY, STORE_KEY } from '../../features/ai/extension/workspace-store.js';

test('restoring unassigned pins reads each saved URL only once, including folder children', () => {
  const store = defaultStore();
  let reads = 0;
  const tabs = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, pinned: true, url: `https://example.test/${i}` }));
  const children = tabs.map(tab => ({ kind: 'entry', id: 'e' + tab.id, get url() { reads++; return tab.url; } }));
  store.spaces[0].pinned = [{ kind: 'folder', id: 'f', children }];
  const { assigned, orphanPinned } = reconcileWindowTabs({ store, tabs, session: 's', members: { tabs: {} } });
  assert.deepEqual(orphanPinned, []);
  for (const tab of tabs) assert.equal(assigned[tab.id].e, 'e' + tab.id);
  assert.equal(reads, tabs.length);
});

test('claimed exact matches give way to a unique path, but ambiguous paths stay unbound', () => {
  const store = defaultStore();
  const pin = id => ({ kind: 'entry', id, url: 'https://example.test/page?' + id });
  store.favorites = [pin('a')];
  store.spaces[0].pinned = [pin('b')];
  const tabs = ['unknown', 'a', 'a', 'b'].map((q, i) => ({ id: i + 1, pinned: true, url: pin(q).url }));
  const { assigned, orphanPinned } = reconcileWindowTabs({ store, tabs, session: 's', members: { tabs: {} } });
  assert.deepEqual(tabs.map(t => assigned[t.id].e), [undefined, 'a', 'b', undefined]);
  assert.deepEqual(orphanPinned, [4]);
});

test('membership and settings reads leave the unrelated storage record untouched', async () => {
  const reads = [];
  const local = { async get(keys) { reads.push(keys); return {}; } };
  const workspace = new WorkspaceStore({ storage: { local } });
  await workspace.readMembers();
  await workspace.readStore();
  assert.deepEqual(reads, [[MEMBERS_KEY], [STORE_KEY]]);
});

test('shared paths skip claimed pins once and stop at two available candidates', () => {
  const store = defaultStore();
  let reads = 0;
  const url = i => 'https://example.test/watch?v=' + i;
  const tabs = Array.from({ length: 300 }, (_, i) => ({ id: i + 1, pinned: true, url: url(i) }));
  store.spaces[0].pinned = tabs.map((tab, i) => ({
    kind: 'entry', get id() { reads++; return 'e' + i; }, url: tab.url,
  }));
  // Claim both ends of the bucket before repeatedly missing the exact URL.
  for (let i = 0; i < 100; i++) tabs[100 + i].url = url(300 + i);
  const hints = Object.fromEntries(tabs.slice(200).map(tab => [tab.id, { s: store.spaces[0].id, e: 'e' + (tab.id - 1) }]));
  const { assigned, orphanPinned } = reconcileWindowTabs({ store, tabs, hints, session: 's', members: { tabs: {} } });
  assert.deepEqual(orphanPinned, []);
  for (const { id } of tabs) assert.equal(assigned[id].e, id > 100 && id <= 200 ? undefined : 'e' + (id - 1));
  assert.ok(reads < 12 * tabs.length, 'repeated candidate scans read ' + reads + ' IDs');
});
