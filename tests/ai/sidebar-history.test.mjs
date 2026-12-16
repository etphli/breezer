import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../features/ai/extension/workspace-store.js';
import { DAILY_KEY } from '../../features/ai/extension/workspace-recovery.js';
import { createSidebarHistory } from '../../features/ai/extension/sidebar-history.js';
import { emptySyncModel, projectWorkspace, recordWorkspaceChanges, materializeWorkspace } from '../../features/ai/extension/workspace-sync-model.js';

const space = 'space-default';
const page = name => ({ url: 'https://example.test/' + name, title: name });
const pin = (store, name) => S.addEntry(store, space, page(name));
const titles = store => store.spaces[0].pinned.map(node => node.title ?? node.name);

function setup(store = S.defaultStore()) {
  const local = { [S.STORE_KEY]: structuredClone(store) };
  const area = values => ({
    get: async keys => structuredClone(Object.fromEntries([keys].flat().map(key => [key, values[key]]))),
    set: async patch => Object.assign(values, structuredClone(patch)),
  });
  const storage = { local: area(local), session: area({}) };
  const workspace = new S.WorkspaceStore({ storage, locks: null });
  return { history: createSidebarHistory(workspace), workspace, storage, read: () => workspace.readStore() };
}

test('pin, rename, move and unpin replay across fresh identities and actual sync tombstones', async () => {
  const { history, read } = setup();
  let model = emptySyncModel(), previous = {};
  async function sync() {
    const current = projectWorkspace(await read());
    model = recordWorkspaceChanges(model, previous, current, 'client_alpha');
    previous = current;
    return materializeWorkspace(model).store;
  }
  const live = { tabId: 41, spaceId: space };
  const { id } = await history.edit(store => pin(store, 'one'), { label: 'Pin', ...live });
  await history.edit(store => S.renameNode(store, id, 'Renamed'), { id, label: 'Rename' });
  await history.edit(store => S.moveNode(store, id, { favorites: true }), { id, label: 'Move' });
  await sync();
  await history.edit(store => S.removeNode(store, id), { id, label: 'Unpin', ...live });
  assert.equal((await sync()).favorites.length, 0);
  const restored = await history.undo();
  assert.notEqual(restored.id, id);
  assert.equal(restored.tabId, 41);
  assert.equal((await sync()).favorites[0].customTitle, 'Renamed');
  assert.equal(model.records['entry/' + id].alive[2], false);
  await Promise.all([history.undo(), history.undo()]);
  assert.deepEqual(titles(await read()), ['one']);
  assert.equal((await read()).spaces[0].pinned[0].customTitle, undefined);
  assert.equal((await history.undo()).present, false);
  assert.deepEqual(titles(await sync()), []);
  const created = await history.redo();
  assert.notEqual(created.id, restored.id);
  await Promise.all([history.redo(), history.redo()]);
  assert.equal((await sync()).favorites[0].id, created.id);
  assert.equal((await history.redo()).id, created.id);
  assert.equal((await sync()).favorites.length, 0);
});

test('folder deletion regroups promoted children without replacing their edits or identities', async () => {
  const store = S.defaultStore();
  const a = pin(store, 'a'), b = pin(store, 'b');
  const { history, workspace, read } = setup(store);
  const { id } = await history.edit(s => S.addFolder(s, space, 'Work'), { label: 'Add folder' });
  await history.edit(s => S.setFolderColor(s, id, 'rose'), { id, label: 'Color' });
  for (const entry of [a, b]) {
    await history.edit(s => S.moveNode(s, entry.id, { spaceId: space, folderId: id }), { id: entry.id, label: 'Move' });
  }
  await history.edit(s => S.removeNode(s, id), { id, label: 'Delete folder' });
  await workspace.update(s => { S.renameNode(s, a.id, 'New'); pin(s, 'concurrent'); });
  const restored = await history.undo();
  assert.notEqual(restored.id, id);
  const folder = S.findNode(await read(), restored.id).node;
  assert.equal(folder.color, 'rose');
  assert.deepEqual(folder.children.map(child => child.id), [a.id, b.id]);
  assert.equal(folder.children[0].customTitle, 'New');
  for (let i = 0; i < 4; i++) await history.undo();
  assert.deepEqual(titles(await read()), ['a', 'b', 'concurrent']);
  for (let i = 0; i < 5; i++) await history.redo();
  assert.deepEqual(titles(await read()), ['a', 'b', 'concurrent']);
});

test('reordering and moving between spaces preserve unrelated edits, prefs and members', async () => {
  const store = S.defaultStore();
  const other = S.addSpace(store);
  const { id } = pin(store, 'a');
  pin(store, 'b'); pin(store, 'c');
  const { workspace, history, read } = setup(store);
  await history.edit(s => S.moveNode(s, id, { spaceId: space, index: 3 }), { id, label: 'Reorder' });
  assert.deepEqual(titles(await read()), ['b', 'c', 'a']);
  await history.edit(s => S.moveNode(s, id, { spaceId: other.id }), { id, label: 'Move' });
  await workspace.update((s, members) => {
    S.renameNode(s, id, 'External');
    S.setPrefs(s, { closeButton: 'always' });
    members.tabs[8] = { s: space, k: members.session, u: 'https://example.test/', e: id };
    pin(s, 'd');
  });
  await history.undo();
  await history.undo();
  const current = await read();
  assert.deepEqual(titles(current), ['a', 'b', 'c', 'd']);
  assert.equal(S.findNode(current, id).node.customTitle, 'External');
  assert.equal(current.prefs.closeButton, 'always');
  assert.equal((await workspace.readMembers()).tabs[8].e, id);
});

for (const scenario of ['rename', 'move', 'new child', 'promoted child moved', 'deleted space', 'full favorites']) {
  test('rejects stale undo atomically for ' + scenario, async () => {
    const store = S.defaultStore();
    const other = S.addSpace(store);
    const folder = S.addFolder(store, space);
    const a = S.addEntry(store, space, page('a'), { folderId: folder.id });
    const b = pin(store, 'b');
    const fav = S.addFavorite(store, page('favorite'));
    const { history, workspace, read } = setup(store);
    const [id, edit, concurrent] = {
      rename: [a.id, s => S.renameNode(s, a.id, 'A'), s => S.renameNode(s, a.id, 'B')],
      move: [b.id, s => S.moveNode(s, b.id, { spaceId: other.id }), s => S.moveNode(s, b.id, { favorites: true })],
      'new child': [undefined, s => S.addFolder(s, space), s => S.addEntry(s, space, page('x'), { folderId: s.spaces[0].pinned[0].id })],
      'promoted child moved': [folder.id, s => S.removeNode(s, folder.id), s => S.moveNode(s, a.id, { favorites: true })],
      'deleted space': [b.id, s => S.removeNode(s, b.id), s => S.removeSpace(s, space)],
      'full favorites': [fav.id, s => S.removeNode(s, fav.id), s => { for (let i = 0; i < S.MAX_FAVORITES; i++) S.addFavorite(s, page(String(i))); }],
    }[scenario];
    await history.edit(edit, { id, label: scenario });
    await workspace.update(concurrent);
    const current = await read();
    await assert.rejects(history.undo(), /sidebar changed/);
    assert.deepEqual(await read(), current);
    assert.equal(history.redoLabel, null);
  });
}

test('failed writes, stale toast tokens, no-ops and new branches keep consistent stacks', async () => {
  const { history, storage, workspace, read } = setup();
  const { id } = await history.edit(s => pin(s, 'a'), { label: 'Pin' });
  const token = history.token;
  await history.edit(s => S.renameNode(s, id, 'A'), { id, label: 'Rename' });
  assert.equal(await history.undo(token), null);
  const save = storage.local.set;
  storage.local.set = async () => { throw new Error('quota'); };
  await assert.rejects(history.undo(), /quota/);
  await assert.rejects(history.edit(s => pin(s, 'b'), { label: 'Failed' }), /quota/);
  storage.local.set = save;
  assert.equal(history.undoLabel, 'Rename');
  await history.undo();
  await history.edit(s => S.renameNode(s, id, ''), { id, label: 'No-op' });
  assert.equal(history.redoLabel, 'Rename');
  await workspace.update(s => S.renameNode(s, id, 'Concurrent'));
  await assert.rejects(history.redo(), /sidebar changed/);
  await history.edit(s => pin(s, 'c'), { label: 'Pin' });
  assert.equal(history.redoLabel, null);
  assert.deepEqual(titles(await read()), ['a', 'c']);
  assert.equal(createSidebarHistory(workspace).undoLabel, null);
});

test('history is bounded and never adds storage keys', async () => {
  const { history, storage, read } = setup();
  const keys = new Set();
  const save = storage.local.set;
  storage.local.set = patch => { Object.keys(patch).forEach(key => keys.add(key)); return save(patch); };
  for (let i = 0; i < 35; i++) await history.edit(s => pin(s, String(i)), { label: 'Pin' });
  for (let i = 0; i < 32; i++) assert.ok(await history.undo());
  assert.equal(await history.undo(), null);
  assert.deepEqual(titles(await read()), ['0', '1', '2']);
  assert.deepEqual([...keys].sort(), [S.STORE_KEY, S.MEMBERS_KEY, DAILY_KEY].sort());
});

test('normalized folder rename preserves concurrent color and expansion changes', async () => {
  const store = S.defaultStore();
  const { id } = S.addFolder(store, space, 'Before');
  const { history, workspace, read } = setup(store);
  await history.edit(s => S.renameNode(s, id, 'x'.repeat(110)), { id, label: 'Rename' });
  await workspace.update(s => { S.setFolderOpen(s, id, false); S.setFolderColor(s, id, 'mint'); });
  await history.undo();
  const folder = S.findNode(await read(), id).node;
  assert.deepEqual([folder.name, folder.open, folder.color], ['Before', false, 'mint']);
  await history.redo();
  assert.equal(S.findNode(await read(), id).node.name, 'x'.repeat(80));
});

test('same-list move across a previous neighbour invalidates undo', async () => {
  const store = S.defaultStore();
  const { id } = pin(store, 'a');
  pin(store, 'b'); pin(store, 'c');
  const { history, workspace, read } = setup(store);
  await history.edit(s => S.moveNode(s, id, { spaceId: space, index: 3 }), { id, label: 'Move' });
  await workspace.update(s => S.moveNode(s, id, { spaceId: space, index: 1 }));
  await assert.rejects(history.undo(), /sidebar changed/);
  assert.deepEqual(titles(await read()), ['b', 'a', 'c']);
});

test('oversized folder dissolution succeeds and clears the history boundary', async () => {
  const store = S.defaultStore();
  const folder = S.addFolder(store, space);
  for (let i = 0; i < 513; i++) S.addEntry(store, space, page(String(i)), { folderId: folder.id });
  const { history, read } = setup(store);
  await history.edit(s => pin(s, 'end'), { label: 'Pin' });
  await history.edit(s => S.removeNode(s, folder.id), { label: 'Delete', id: folder.id });
  assert.equal(history.undoLabel, null);
  assert.equal(titles(await read()).length, 514);
});
