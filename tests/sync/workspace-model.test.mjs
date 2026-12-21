import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultStore, addSpace, addFolder, addEntry, addFavorite, renameSpace, renameNode, removeNode, removeSpace, setFolderOpen, moveNode, setFolderColor, setSpaceIcon, setPrefs, buildSidebarModel } from '../../features/ai/extension/workspace-store.js';
import { emptySyncModel, projectWorkspace, recordWorkspaceChanges, mergeSyncModels, materializeWorkspace, validateSyncModel } from '../../features/ai/extension/workspace-sync-model.js';

const initial = () => {
  const store = defaultStore();
  const folder = addFolder(store, 'space-default', 'Work');
  const entry = addEntry(store, 'space-default', { url: 'https://example.test/same', title: 'One' }, { folderId: folder.id });
  const second = addSpace(store, { name: 'Second', tone: 'rose' });
  const duplicate = addEntry(store, second.id, { url: entry.url, title: 'Two' });
  addFavorite(store, { url: entry.url, title: 'Favorite' });
  const model = recordWorkspaceChanges(emptySyncModel(), {}, projectWorkspace(store), 'client_alpha');
  return { store, model, folder, entry, second, duplicate };
};
const edit = (model, store, client, fn) => {
  const changed = structuredClone(store); fn(changed);
  return recordWorkspaceChanges(model, projectWorkspace(store), projectWorkspace(changed), client);
};

test('floating bar stays local so older clients can validate the entire workspace', () => {
  const store = defaultStore();
  const before = projectWorkspace(store, {});
  assert.ok(!('appearance/floatingBar' in before));
  assert.deepEqual(projectWorkspace(store, { floatingBar: true }), before);
  const model = recordWorkspaceChanges(emptySyncModel(), {}, before, 'client_alpha');
  model.records['appearance/floatingBar'] = { appearance: [1, 'client_alpha', true] };
  assert.throws(() => validateSyncModel(model), /Invalid workspace sync field/);
});

test('persistent identity preserves duplicate URLs; local IDs and folder expansion never sync', () => {
  const { store, model, folder } = initial();
  store.tabs = { 12: 'secret' }; store.members = { 123: { windowId: 2 } };
  setFolderOpen(store, folder.id, false);
  const projection = projectWorkspace(store);
  assert.doesNotMatch(JSON.stringify(projection), /secret|windowId|members|"open"/);
  const restored = materializeWorkspace(model, store).store;
  assert.equal(restored.spaces[0].pinned[0].open, false);
  assert.equal(restored.spaces[0].pinned[0].children[0].url, restored.spaces[1].pinned[0].url);
  assert.notEqual(restored.spaces[0].pinned[0].children[0].id, restored.spaces[1].pinned[0].id);
  assert.equal(restored.favorites.length, 1);
});

test('restoring many folder states reads local pins a linear number of times', t => {
  const store = defaultStore(), count = 1000;
  store.spaces[0].pinned = Array.from({ length: count }, (_, i) => ({ kind: 'folder', id: `folder-${i}`, name: `Folder ${i}`, open: i % 2 === 0, children: [] }));
  const model = recordWorkspaceChanges(emptySyncModel(), {}, projectWorkspace(store), 'client_alpha');
  let reads = 0;
  store.spaces[0].pinned = new Proxy(store.spaces[0].pinned, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
    return Reflect.get(target, key, receiver);
  } });
  const restored = materializeWorkspace(model, store).store;
  assert.equal(restored.spaces[0].pinned.length, count);
  assert.ok(restored.spaces[0].pinned.every((node, i) => node.open === (i % 2 === 0)));
  t.diagnostic(`${reads} local pin reads for ${count} folders`);
  assert.ok(reads <= count * 2, `Repeated local scans read ${reads} pins`);
});

test('folder expansion preserves the first match within the last matching local space', () => {
  const { store, model, folder } = initial();
  store.spaces[0].pinned = [{ ...folder, open: true }, { ...folder, open: false }];
  store.spaces[1].pinned = [{ ...folder, open: false }, { ...folder, open: true }];
  assert.equal(materializeWorkspace(model, store).store.spaces[0].pinned[0].open, false);
  store.spaces[1].pinned = [];
  assert.equal(materializeWorkspace(model, store).store.spaces[0].pinned[0].open, true);
  store.spaces[0].pinned = [];
  assert.equal(materializeWorkspace(model, store).store.spaces[0].pinned[0].open, true);
});

test('folder restoration skips unrelated pins once all matching states are found', () => {
  for (const count of [0, 1, 2]) {
    const store = defaultStore();
    store.spaces[0].pinned = Array.from({ length: count }, (_, i) => ({ kind: 'folder', id: `folder-${i}`, name: 'Folder', open: false, children: [] }));
    const model = recordWorkspaceChanges(emptySyncModel(), {}, projectWorkspace(store), 'client_alpha');
    store.spaces[0].pinned.push(...Array.from({ length: 1000 }, (_, i) => ({ kind: 'entry', id: `entry-${i}`, url: 'https://example.test/', title: 'Unrelated' })));
    let reads = 0;
    store.spaces[0].pinned = new Proxy(store.spaces[0].pinned, { get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    } });
    materializeWorkspace(model, store);
    assert.ok(reads <= count * 2, `${count} folders caused ${reads} unrelated pin reads`);
  }
});

test('two offline clients converge with concurrent rename, move, independent field edits and restart', () => {
  const { store, model, entry, second } = initial();
  const alpha = edit(model, store, 'client_alpha', s => { renameSpace(s, second.id, 'Team'); renameNode(s, entry.id, 'Changed'); });
  const beta = edit(model, store, 'client_beta1', s => { moveNode(s, entry.id, { spaceId: second.id }); s.spaces[1].tone = 'tide'; });
  const a = mergeSyncModels(alpha, beta), b = mergeSyncModels(beta, alpha);
  assert.deepEqual(a, b);
  assert.deepEqual(mergeSyncModels(a, a), a);
  const { store: restored } = materializeWorkspace(JSON.parse(JSON.stringify(a)));
  assert.equal(restored.spaces[1].name, 'Team');
  assert.equal(restored.spaces[1].tone, 'tide');
  assert.equal(restored.spaces[1].pinned.find(n => n.id === entry.id).customTitle, 'Changed');
});

test('deletions survive stale clients, later edits and concurrent folder/space removal', () => {
  const { store, model, folder, entry, second } = initial();
  const alpha = edit(model, store, 'client_alpha', s => removeNode(s, entry.id));
  const beta = edit(model, store, 'client_beta1', s => renameNode(s, entry.id, 'Offline rename'));
  const merged = mergeSyncModels(alpha, beta);
  assert.deepEqual(merged, mergeSyncModels(beta, alpha));
  assert.equal(materializeWorkspace(mergeSyncModels(merged, model)).store.spaces[0].pinned[0].children.length, 0);
  const folderRemoved = edit(model, store, 'client_alpha', s => removeNode(s, folder.id));
  const spaceRemoved = edit(model, store, 'client_beta1', s => removeSpace(s, second.id));
  const restored = materializeWorkspace(mergeSyncModels(folderRemoved, spaceRemoved)).store;
  assert.equal(restored.spaces.length, 1);
  assert.equal(restored.spaces[0].pinned.filter(n => n.kind === 'entry').length, 2);
});

test('same-field ties use stable client order; merge is associative', () => {
  const { store, model, second } = initial();
  const a = edit(model, store, 'client_alpha', s => renameSpace(s, second.id, 'Alpha'));
  const b = edit(model, store, 'client_beta1', s => renameSpace(s, second.id, 'Beta'));
  const c = edit(model, store, 'client_gamma', s => renameSpace(s, second.id, 'Gamma'));
  assert.deepEqual(mergeSyncModels(mergeSyncModels(a, b), c), mergeSyncModels(a, mergeSyncModels(b, c)));
  assert.equal(materializeWorkspace(mergeSyncModels(a, b)).store.spaces[1].name, 'Beta');
});

test('appearance allowlist includes only supported preferences and keeps field-level changes', () => {
  const store = defaultStore();
  const before = projectWorkspace(store, { theme: 'mint' });
  const base = recordWorkspaceChanges(emptySyncModel(), {}, before, 'client_alpha');
  const after = projectWorkspace(store, { theme: 'rose' });
  const changed = recordWorkspaceChanges(base, before, after, 'client_beta1');
  assert.equal(materializeWorkspace(changed).appearance.theme, 'rose');
  assert.ok(!('showBookmarks' in materializeWorkspace(changed).appearance));
  assert.throws(() => validateSyncModel({ version: 1, records: { 'appearance/password': { appearance: [1, 'client_alpha', 'secret'] } } }));
});

test('malformed and future data reject without mutating either client', () => {
  const { model } = initial(); const before = JSON.stringify(model);
  for (const bad of [null, { version: 2, records: {} }, { version: 1, records: { 'entry/valid': { password: [1, 'client_alpha', 'secret'] } } }, { version: 1, records: { 'entry/valid': { title: [1, 'bad', 'Title'] } } }]) {
    assert.throws(() => mergeSyncModels(model, bad));
    assert.equal(JSON.stringify(model), before);
  }
});

test('concurrent deletion of different last spaces recovers a usable stable identity', () => {
  const { store, model, second } = initial();
  const a = edit(model, store, 'client_alpha', s => removeSpace(s, 'space-default'));
  const b = edit(model, store, 'client_beta1', s => removeSpace(s, second.id));
  const merged = mergeSyncModels(a, b);
  const recovered = materializeWorkspace(merged).store;
  assert.equal(recovered.spaces.length, 1);
  assert.notEqual(recovered.spaces[0].id, 'space-default');
  assert.deepEqual(recovered, materializeWorkspace(mergeSyncModels(b, a)).store);
  const changed = edit(merged, recovered, 'client_alpha', s => { renameSpace(s, s.spaces[0].id, 'Recovered'); });
  assert.equal(materializeWorkspace(changed).store.spaces[0].name, 'Recovered');
});

test('concurrent capacity overflow rejects instead of silently losing saved items', () => {
  const store = defaultStore();
  for (let i = 0; i < 7; i += 1) addSpace(store, { name: `Space ${i}` });
  const model = recordWorkspaceChanges(emptySyncModel(), {}, projectWorkspace(store), 'client_alpha');
  const a = edit(model, store, 'client_alpha', s => addSpace(s, { name: 'A' }));
  const b = edit(model, store, 'client_beta1', s => addSpace(s, { name: 'B' }));
  assert.throws(() => materializeWorkspace(mergeSyncModels(a, b)), /exceed 9 spaces/);
  assert.equal(materializeWorkspace(a).store.spaces.length, 9);
  assert.equal(store.spaces.length, 8);
});

test('clock and payload limits fail without replacing local state', () => {
  const { store, model } = initial();
  model.records.preferences.newTabPosition[0] = Number.MAX_SAFE_INTEGER;
  assert.throws(() => edit(model, store, 'client_alpha', s => { s.prefs.newTabPosition = 'top'; }), /clock is exhausted/);
  const huge = { version: 1, records: { preferences: { closeButton: [1, 'client_alpha', 'x'.repeat(1024 * 1024)] } } };
  assert.throws(() => validateSyncModel(huge), /storage limit/);
});

test('incomplete or conflicting cross-kind identities reject instead of dropping an item during normalization', () => {
  const { model } = initial();
  const incomplete = structuredClone(model);
  incomplete.records['entry/incomplete'] = { alive: [1000, 'client_alpha', true] };
  assert.throws(() => validateSyncModel(incomplete), /Incomplete synced record/);
  const collision = structuredClone(model);
  const entry = Object.values(collision.records).find(record => record.url);
  collision.records['entry/space-default'] = structuredClone(entry);
  assert.throws(() => validateSyncModel(collision), /Conflicting synced identities/);
});

test('folder colors and sections stay device-local and survive a remote rename and move', () => {
  const { store, model, folder, second } = initial();
  const entry = addEntry(store, 'space-default', { url: 'https://example.test/another', title: 'Another page' });
  const plain = projectWorkspace(store);
  setFolderColor(store, folder.id, '#3a7bd5');
  moveNode(store, folder.id, { spaceId: 'space-default', section: 'today' });
  setPrefs(store, { folderColors: 'row' });
  const projection = projectWorkspace(store);
  assert.deepEqual(projection, plain, 'color, mode and display section leave existing sync positions intact');
  const sidebar = buildSidebarModel({ store, records: {}, tabs: [], activeSpaceId: 'space-default' });
  assert.deepEqual(sidebar.pinned.map(node => node.entry?.id || node.folder.id), [folder.id, entry.id], 'legacy sections keep saved slot order');
  assert.deepEqual(Object.keys(projection.preferences).sort(), ['closeButton', 'newTabPosition']);
  // The model a 1.2.6 client reads keeps exactly the fields its validator allows.
  const local = recordWorkspaceChanges(model, plain, projection, 'client_alpha');
  assert.doesNotMatch(JSON.stringify(validateSyncModel(local)), /folderColors|"color"|3a7bd5|"section"/);
  const remote = edit(model, materializeWorkspace(model).store, 'client_beta1', s => {
    renameNode(s, folder.id, 'Renamed');
    moveNode(s, folder.id, { spaceId: second.id });
  });
  const restored = materializeWorkspace(mergeSyncModels(local, remote), store).store;
  const moved = restored.spaces.find(s => s.id === second.id).pinned.find(n => n.id === folder.id);
  assert.equal(moved.name, 'Renamed');
  assert.equal(moved.color, '#3a7bd5');
  assert.equal(moved.section, 'today');
  assert.equal(restored.prefs.folderColors, 'row');
  // A device that never colored the folder materializes it uncolored with the default mode.
  const other = materializeWorkspace(remote).store;
  const otherFolder = other.spaces.flatMap(s => s.pinned).find(n => n.id === folder.id);
  assert.equal('color' in otherFolder, false);
  assert.equal('section' in otherFolder, false);
  assert.equal(other.prefs.folderColors, 'off');
});

test('space icons are optional, allowlisted, and retained by identity across sync', () => {
  const { store, model, second } = initial();
  setSpaceIcon(store, second.id, 'briefcase');
  assert.throws(() => setSpaceIcon(store, second.id, 'invalid'), /Unknown space icon/);
  const third = addSpace(store, { name: 'Reading', tone: 'tide', icon: 'book' });
  assert.equal(third.icon, 'book');
  assert.equal(projectWorkspace(store)[`space/${second.id}`].icon, undefined);
  const remote = edit(model, materializeWorkspace(model).store, 'client_beta1', s => renameSpace(s, second.id, 'Renamed'));
  const result = materializeWorkspace(remote, store).store;
  assert.deepEqual(result.spaces.map(space => [space.name, space.icon]), [['Personal', undefined], ['Renamed', 'briefcase']]);
});
