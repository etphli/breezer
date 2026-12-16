import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupTargets, canSleep, organization, sortedTabs, tidyPins } from '../../features/ai/extension/workspace-organization.js';
import { addEntry, addFolder, defaultStore, normalizeStore } from '../../features/ai/extension/workspace-store.js';

const tab = (id, props = {}) => ({ id, index: id, windowId: 1, url: 'https://example.test/', ...props });
const ids = tabs => tabs.map(t => t.id);

test('dedupe preserves the selected copy then recency, including exact fragments and query strings', () => {
  const tabs = [
    tab(1, { lastAccessed: 22 }), tab(2, { highlighted: true, lastAccessed: 12 }), tab(3, { pinned: true }),
    tab(4, { url: 'https://example.test/#a', lastAccessed: 13, groupId: 42 }),
    tab(5, { url: 'https://example.test/#a', lastAccessed: 14 }),
    tab(6, { url: 'https://example.test/?id=2' }),
  ];
  assert.deepEqual(ids(cleanupTargets(tabs, { duplicates: true })), [1, 4]);
  tabs[0].active = true;
  assert.deepEqual(ids(cleanupTargets(tabs, { duplicates: true })), [2, 4]);
  assert.deepEqual(ids(cleanupTargets(tabs, { before: 14 })), [2, 4]);
});

test('sleep and cleanup skip protected tabs, and already discarded pages stay unloaded', () => {
  for (const props of [
    { active: true }, { audible: true, mutedInfo: { muted: true } }, { capturing: true },
    { sharingState: { microphone: true } }, { sharingState: { camera: true } }, { sharingState: { screen: true } },
    { hasUnsavedChanges: true }, { autoDiscardable: false }, { incognito: true },
    { splitViewId: 0 }, { pendingUrl: 'https://other.test' }, { status: 'loading' },
  ]) {
    assert.equal(canSleep(tab(1, props)), false);
    assert.deepEqual(cleanupTargets([tab(1, props)]), []);
  }
  assert.equal(canSleep(tab(1, { discarded: true })), false);
  assert.equal(canSleep(tab(1, { pinned: true })), true);
});

test('stable site and title sort keep native groups and pinned slots fixed', () => {
  const tabs = [
    tab(1, { pinned: true }), tab(2, { title: 'Tab 11', url: 'https://z.test/' }),
    tab(3, { title: 'B', groupId: 9 }), tab(4, { title: 'A', groupId: 9 }),
    tab(5, { title: 'Tab 2', url: 'https://a.test/' }), tab(6, { title: 'Tab 2', url: 'https://a.test/b' }),
  ];
  assert.deepEqual(ids(sortedTabs(tabs, 'site')), [1, 5, 3, 4, 6, 2]);
  assert.deepEqual(ids(sortedTabs(tabs, 'title')), [1, 5, 4, 3, 6, 2]);
});

test('Tidy merges into an existing folder, keeps live bindings and reverses deletions with fresh IDs', () => {
  const store = defaultStore();
  const { id } = store.spaces[0];
  const folder = addFolder(store, id, 'My reading');
  const url = 'https://books.test/one';
  addEntry(store, id, { url }, { folderId: folder.id });
  const duplicate = addEntry(store, id, { url });
  const live = addEntry(store, id, { url });
  const next = addEntry(store, id, { url: 'https://books.test/two' });
  const before = structuredClone(store);
  const undo = tidyPins(store, id, new Set([live.id]));
  assert.deepEqual(ids(folder.children.slice(1)), [live.id, next.id]);
  assert.equal(store.spaces[0].pinned.length, 1);
  const normalized = normalizeStore(store);
  undo(normalized);
  assert.notEqual(normalized.spaces[0].pinned[1].id, duplicate.id);
  before.spaces[0].pinned[1].id = normalized.spaces[0].pinned[1].id;
  assert.deepEqual(normalized, before);
  folder.name = 'Edited elsewhere';
  assert.throws(() => undo(store), /changed/);
});

test('large cleanup records only actual closes and keeps failed restores retryable', async () => {
  let tabs = Array.from({ length: 1000 }, (_, i) => tab(i, { active: i === 0 }));
  const session = {};
  const store = defaultStore();
  const space = store.spaces[0];
  const state = { store, activeSpaceId: space.id, windowId: 1, model: { today: tabs, space },
    records: Object.fromEntries(tabs.map(t => [t.id, { s: space.id }])) };
  let queries = 0;
  const api = { storage: { session: {
    get: async () => structuredClone(session),
    set: async patch => Object.assign(session, structuredClone(patch)),
  } }, tabs: {
    query: async () => {
      if (++queries === 2) tabs[1].audible = true;
      return structuredClone(tabs);
    },
    remove: async targets => {
      const selected = new Set(targets);
      tabs = tabs.filter(t => !selected.has(t.id) || t.id === 2);
      throw new Error('Partial failure');
    },
  } };
  const tools = organization({ api, state, showToast() {}, restoreClosed: async items =>
    ({ failed: items.slice(1), restored: [{ ...items[0], id: 2000 }] }) });
  await tools.clean();
  assert.deepEqual(ids(tabs), [0, 1, 2]);
  const [batch] = await tools.history();
  assert.equal(batch.items.length, 997);
  assert.equal(batch.items[0].index, 3);
  await tools.restore(batch.id);
  assert.equal((await tools.history())[0].items.length, 996);
  assert.equal(store.spaces[0].pinned.length, 0);
});
