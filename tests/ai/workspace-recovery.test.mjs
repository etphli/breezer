import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorkspaceRecovery, DAILY_KEY, DAMAGED_KEY } from '../../features/ai/extension/workspace-recovery.js';
import { WorkspaceStore, LOCK_NAME, STORE_KEY, MEMBERS_KEY, defaultStore, normalizeStore, addFolder, addEntry, addFavorite } from '../../features/ai/extension/workspace-store.js';
import { WorkspaceSync, SYNC_LOCAL_KEY } from '../../features/ai/extension/workspace-sync.js';

function fixture() {
  let day = 100;
  const data = { [MEMBERS_KEY]: { tabs: { 7: { u: 'https://private.test/' } } } };
  const writes = [];
  const local = {
    async get(keys) {
      assert.ok(keys[0] === DAILY_KEY && keys.every(key => [DAILY_KEY, SYNC_LOCAL_KEY].includes(key)));
      return structuredClone({ [DAILY_KEY]: data[DAILY_KEY] });
    },
    async set(values) {
      if (Object.hasOwn(values, local.fail)) throw new Error('Quota exceeded');
      writes.push(...Object.keys(values));
      Object.assign(data, structuredClone(values));
    },
  };
  function open() {
    const recovery = createWorkspaceRecovery(STORE_KEY, normalizeStore, () => day * 86_400_000);
    return {
      read: () => recovery.read(local, structuredClone(data[STORE_KEY])),
      async save(store) {
        await local.set({ [STORE_KEY]: store });
        await recovery.backup(local, store);
      },
    };
  }
  return { data, writes, local, open, tomorrow: () => day++ };
}

function saved() {
  const store = defaultStore();
  const space = store.spaces[0].id;
  const folder = addFolder(store, space, 'Work');
  addEntry(store, space, { url: 'https://pin.test/', customTitle: 'Pinned' }, { folderId: folder.id });
  addFavorite(store, { url: 'https://favorite.test/' });
  store.rev = 4;
  return store;
}

test('first save, many edits and a second window retain one daily snapshot of saved fields only', async () => {
  const f = fixture();
  const window = f.open();
  assert.deepEqual(await window.read(), defaultStore());
  assert.deepEqual(f.writes, []);
  const store = saved();
  await window.save({ ...store, history: ['https://private.test/'] });
  assert.deepEqual(JSON.parse(f.data[DAILY_KEY].payload), store);
  for (let i = 0; i < 10; i++) {
    store.rev++;
    await window.save(store);
  }
  assert.deepEqual(await f.open().read(), store);
  assert.equal(f.writes.filter(key => key === DAILY_KEY).length, 1);
  f.tomorrow();
  await window.read();
  assert.deepEqual(JSON.parse(f.data[DAILY_KEY].payload), store);
  assert.equal(f.writes.filter(key => key === DAILY_KEY).length, 2);
  assert.deepEqual(Object.keys(f.data).sort(), [DAILY_KEY, MEMBERS_KEY, STORE_KEY].sort());
});

test('restart preserves the exact damaged record before restoring pins and favorites', async () => {
  for (const damage of [null, 'unreadable', undefined, { ...saved(), spaces: [] }, { ...saved(), favorites: null },
    { ...saved(), rev: 13, spaces: [{ ...saved().spaces[0], pinned: [{ kind: 'folder', id: 'x', children: null }] }] }]) {
    const f = fixture();
    const store = saved();
    await f.open().save(store);
    f.data[STORE_KEY] = damage;
    f.writes.length = 0;
    const result = await f.open().read();
    assert.deepEqual(result, { ...store, rev: Math.max(4, damage?.rev ?? 0) + 1 });
    assert.deepEqual(f.data[STORE_KEY], result);
    assert.deepEqual(f.data[DAMAGED_KEY], damage);
    assert.deepEqual(f.writes, damage === undefined ? [STORE_KEY] : [DAMAGED_KEY, STORE_KEY]);
  }
});

test('bad checksums, invalid JSON, future snapshots, duplicate IDs and unsafe pins cannot replace originals', async () => {
  for (const kind of ['checksum', 'json', 'day', 'duplicate', 'unsafe', 'malformed', 'missing']) {
    const f = fixture();
    const store = saved();
    await f.open().save(store);
    const snapshot = f.data[DAILY_KEY];
    if (kind === 'day') snapshot.day++;
    if (kind === 'duplicate') store.favorites[0].id = store.spaces[0].pinned[0].id;
    if (kind === 'unsafe') store.favorites[0].url = 'javascript:alert(1)';
    if (kind === 'malformed') store.favorites[0].url = 'https://';
    snapshot.payload = kind === 'json' ? '{' : JSON.stringify(store);
    snapshot.sha256 = kind === 'checksum' ? 'wrong' : createHash('sha256').update(snapshot.payload).digest('hex');
    if (kind === 'missing') delete f.data[DAILY_KEY];
    f.data[STORE_KEY] = 'damaged';
    f.writes.length = 0;
    await assert.rejects(f.open().read(), /left untouched/);
    assert.equal(f.data[STORE_KEY], 'damaged');
    assert.deepEqual(f.writes, []);
  }
});

test('quota failure retries optional backup and blocks replacement when preservation fails', async () => {
  const f = fixture();
  const window = f.open();
  f.local.fail = DAILY_KEY;
  await window.save(saved());
  assert.equal(f.data[DAILY_KEY], undefined);
  f.local.fail = DAMAGED_KEY;
  await window.read();
  assert.ok(f.data[DAILY_KEY]);
  f.data[STORE_KEY] = 'bad';
  await assert.rejects(window.read(), /Quota/);
  assert.equal(f.data[STORE_KEY], 'bad');
  f.local.fail = STORE_KEY;
  await assert.rejects(window.read(), /Quota/);
  assert.equal(f.data[DAMAGED_KEY], 'bad');
  assert.equal(f.data[STORE_KEY], 'bad');
});

test('oversized, newer-version and private originals stay in place without duplication', async () => {
  const f = fixture();
  await f.open().save(saved());
  const marked = saved();
  marked.favorites[0].incognito = true;
  for (const raw of ['🌊'.repeat(270000), { version: 2 }, marked, { tabs: ['private'] }]) {
    f.data[STORE_KEY] = raw;
    f.writes.length = 0;
    await assert.rejects(f.open().read(), /left untouched/);
    assert.deepEqual(f.writes, []);
  }
});

test('valid empty pins and older preferences are never interpreted as damage', async () => {
  const f = fixture();
  await f.open().save(saved());
  const empty = defaultStore();
  delete empty.prefs;
  f.data[STORE_KEY] = empty;
  assert.deepEqual(await f.open().read(), defaultStore());
  assert.equal(f.data[DAMAGED_KEY], undefined);
});

test('a large valid workspace remains usable without evicting an earlier backup', async () => {
  const f = fixture();
  const window = f.open();
  await window.save(saved());
  const previous = structuredClone(f.data[DAILY_KEY]);
  f.tomorrow();
  const store = saved();
  for (let i = 0; i < 140; i++) {
    addEntry(store, store.spaces[0].id, { url: 'https://large.test/' + 'a'.repeat(7900) + i });
  }
  await window.save(store);
  assert.deepEqual(await window.read(), store);
  assert.deepEqual(f.data[DAILY_KEY], previous);
});

test('a private context neither snapshots nor repairs shared local storage', async t => {
  const f = fixture();
  const chrome = globalThis.chrome;
  t.after(() => {
    if (chrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = chrome;
  });
  globalThis.chrome = { extension: { inIncognitoContext: true } };
  f.data[STORE_KEY] = saved();
  await f.open().read();
  f.data[STORE_KEY] = null;
  await f.open().read();
  assert.deepEqual(f.writes, []);
});

function wired(initial) {
  const data = { [STORE_KEY]: initial };
  const reads = [], writes = [];
  let tail = Promise.resolve(), requests = 0, held = false;
  const locks = { request(name, fn) {
    assert.equal(name, LOCK_NAME);
    requests++;
    const next = tail.then(async () => {
      held = true;
      try { return await fn(); } finally { held = false; }
    });
    tail = next.catch(() => {});
    return next;
  } };
  const storage = {
    local: {
      async get(keys) {
        const list = [keys].flat();
        if (list.includes(STORE_KEY) || list.includes(DAILY_KEY)) assert.ok(held);
        reads.push(list);
        return structuredClone(Object.fromEntries(list.filter(key => data[key] !== undefined).map(key => [key, data[key]])));
      },
      async set(values) {
        if (STORE_KEY in values || DAILY_KEY in values || DAMAGED_KEY in values) assert.ok(held);
        writes.push(...Object.keys(values));
        Object.assign(data, structuredClone(values));
      },
    },
    session: { async get(key) { return { [key]: 'session' }; } },
  };
  const remote = { configured: true, workspaceEnabled: true, providerId: 'p', vaultId: 'v', model: '' };
  const bridge = {
    async read() { return { ...remote }; },
    async exchange(request) { remote.model = request.model; return { ...remote }; },
    async getAppearance() { return {}; },
  };
  return { data, reads, writes, remote, requests: () => requests,
    open: () => new WorkspaceStore({ storage, locks }),
    sync: new WorkspaceSync({ storage, locks, bridge, makeClientId: () => 'client_test' }),
  };
}

test('two windows serialize recovery with edits, without nested locks or repeat daily reads', async () => {
  const f = wired();
  const a = f.open(), b = f.open();
  await a.update(store => addFavorite(store, { url: 'https://first.test/' }));
  assert.equal(JSON.parse(f.data[DAILY_KEY].payload).rev, 1);
  assert.equal(f.reads.filter(keys => keys.includes(DAILY_KEY)).length, 1);
  f.data[STORE_KEY] = { version: 1, rev: 9, spaces: [] };
  const [restored, , , result] = await Promise.all([
    a.readStore(),
    b.update(store => addFavorite(store, { url: 'https://second.test/' })),
    a.update(store => addFavorite(store, { url: 'https://third.test/' })),
    b.read(),
  ]);
  assert.equal(restored.rev, 10);
  assert.equal(result.store.rev, 12);
  assert.deepEqual(result.store.favorites.map(item => item.url), ['https://first.test/', 'https://second.test/', 'https://third.test/']);
  assert.equal(f.requests(), 5);
  assert.equal(f.reads.filter(keys => keys.includes(DAILY_KEY)).length, 2);
  assert.equal(f.writes.filter(key => key === DAILY_KEY).length, 1);
  assert.equal(f.data[DAMAGED_KEY].rev, 9);
});

test('transactions preserve legacy pins and reject unrecoverable damage before editing', async () => {
  const legacy = { version: 1, spaces: saved().spaces };
  const f = wired(legacy);
  const workspace = f.open();
  await workspace.update(store => { store.spaces[0].name = 'Edited'; });
  assert.deepEqual(f.data[STORE_KEY].spaces[0].pinned, legacy.spaces[0].pinned);
  f.data[STORE_KEY] = null;
  delete f.data[DAILY_KEY];
  await assert.rejects(workspace.update(() => assert.fail('unexpected edit')), /left untouched/);
  assert.equal((await f.sync.cycle()).phase, 'error');
  assert.equal(f.remote.model, '');
  assert.equal(f.data[STORE_KEY], null);
});

test('sync restores safely without publishing stale snapshot deletions or losing subsequent edits', async () => {
  for (const viaStore of [false, true]) {
    const f = wired(saved());
    const workspace = f.open();
    assert.equal((await f.sync.cycle()).phase, 'reconciled');
    await workspace.update(store => addFavorite(store, { url: 'https://newer.test/' }));
    assert.equal((await f.sync.cycle()).phase, 'reconciled');
    f.data[STORE_KEY] = 'bad';
    if (viaStore) await workspace.update(store => { store.spaces[0].name = 'After recovery'; });
    assert.equal((await f.sync.cycle()).phase, 'reconciled');
    assert.equal(f.data[DAMAGED_KEY], 'bad');
    assert.ok(f.data[STORE_KEY].favorites.some(item => item.url === 'https://newer.test/'));
    if (viaStore) assert.equal(f.data[STORE_KEY].spaces[0].name, 'After recovery');
    const joining = wired();
    joining.remote.model = f.remote.model;
    assert.equal((await joining.sync.cycle()).phase, 'reconciled');
    assert.deepEqual(JSON.parse(joining.data[DAILY_KEY].payload), joining.data[STORE_KEY]);
  }
});

test('missing primary and daily backup cannot publish deletions to an existing vault', async () => {
  for (const editFirst of [false, true]) {
    const f = wired(saved());
    assert.equal((await f.sync.cycle()).phase, 'reconciled');
    const original = structuredClone(f.data[STORE_KEY]);
    delete f.data[STORE_KEY];
    delete f.data[DAILY_KEY];
    if (editFirst) await f.open().update(store => { store.spaces[0].name = 'Fresh edit'; });
    assert.equal((await f.sync.cycle()).phase, 'reconciled');
    assert.deepEqual(f.data[STORE_KEY]?.favorites, original.favorites);
    assert.deepEqual(f.data[STORE_KEY]?.spaces[0].pinned, original.spaces[0].pinned);
    if (editFirst) assert.equal(f.data[STORE_KEY].spaces[0].name, 'Fresh edit');
    assert.ok(f.data[DAILY_KEY]);
  }
});

test('daily rotation retains one verified fallback without chaining old snapshots', async () => {
  const f = fixture();
  const store = saved();
  const window = f.open();
  await window.save(store);
  f.tomorrow();
  store.rev++;
  store.favorites = [];
  await window.save(store);
  f.tomorrow();
  await window.save({ ...store, rev: 6 });

  const snapshot = f.data[DAILY_KEY];
  snapshot.payload = 'corrupt';
  f.data[STORE_KEY] = 'damaged';
  assert.deepEqual(await f.open().read(), { ...store, rev: 6 });
  assert.equal(f.data[DAMAGED_KEY], 'damaged');
  assert.equal(snapshot.previous.day, 101);
  assert.equal(snapshot.previous.previous, undefined);
});

test('fallback refuses unverified, future and out-of-order copies', async () => {
  for (const damage of ['checksum', 'day', 'future']) {
    const f = fixture();
    await f.open().save(saved());
    f.tomorrow();
    await f.open().save(saved());
    const snapshot = f.data[DAILY_KEY];
    snapshot.sha256 = 'damaged';
    if (damage === 'checksum') snapshot.previous.sha256 = 'bad';
    if (damage === 'day') snapshot.previous.day = snapshot.day;
    if (damage === 'future') snapshot.day++;
    f.data[STORE_KEY] = 'damaged';
    await assert.rejects(f.open().read(), /left untouched/);
    assert.equal(f.data[STORE_KEY], 'damaged');
  }
});

test('repairing a corrupt daily snapshot preserves its last verified fallback', async () => {
  const f = fixture();
  const store = saved();
  await f.open().save(store);
  f.tomorrow();
  await f.open().save({ ...store, rev: 5, favorites: [] });
  f.data[DAILY_KEY].sha256 = 'bad';
  await f.open().read();
  f.data[DAILY_KEY].payload = 'damaged again';
  f.data[STORE_KEY] = 'damaged';
  assert.deepEqual(await f.open().read(), { ...store, rev: 5 });
});
