import test from 'node:test';
import assert from 'node:assert/strict';
import { compactHome, openCompact, ORIGINS_KEY, promoteCompact } from '../../features/ai/extension/compact-window.js';

function fixture() {
  let saved = {};
  const calls = [];
  const windows = {
    42: { id: 42, type: 'normal', incognito: false, tabs: [{ groupId: -1 }, { groupId: 3 }, { groupId: 3 }, { groupId: -1 }] },
    70: { id: 70, type: 'popup', incognito: false },
    77: { id: 77, type: 'normal', incognito: true },
  };
  const tab = { id: 9, windowId: 70, active: true, incognito: false, url: 'https://a.test/', pendingUrl: undefined };
  let nextWindow = 80;
  const api = {
    storage: { session: { get: async () => saved, set: async value => { saved = { ...saved, ...value }; } } },
    windows: {
      get: async id => { if (!windows[id]) throw new Error('No window'); return windows[id]; },
      create: async options => { calls.push(['create', options]); const id = nextWindow++; return { id, tabs: [{ id: id + 100 }] }; },
      update: async (id, options) => calls.push(['focus', id, options]),
    },
    tabs: {
      get: async () => ({ ...tab }),
      move: async (id, options) => { calls.push(['move', id, options]); return { id, ...options }; },
      update: async (id, options) => calls.push(['activate', id, options]),
    },
  };
  return { api, calls, windows, tab, origins: () => saved[ORIGINS_KEY] };
}

test('a compact link records a return only to a regular window in this profile', async () => {
  const { api, calls, origins } = fixture();
  await openCompact(api, 'https://b.test/', { windowId: 42, index: 2 });
  assert.deepEqual(calls[0], ['create', { type: 'popup', width: 620, height: 720, focused: true, url: 'https://b.test/' }]);
  assert.deepEqual(origins(), [{ tabId: 180, popupId: 80, windowId: 42, index: 2 }]);
  for (const returnTo of [undefined, { windowId: 77, index: 0 }, { windowId: 70, index: 0 }, { windowId: 99, index: 0 }, { windowId: 42 }]) {
    await openCompact(api, 'https://b.test/', returnTo);
  }
  assert.equal(origins().length, 1);
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'chrome://settings', '']) {
    assert.equal(await openCompact(api, url, { windowId: 42, index: 0 }), null);
  }
  assert.equal(calls.length, 6);
});

test('records stay bounded and later popups replace stale entries for reused tab IDs', async () => {
  const { api, origins } = fixture();
  await Promise.all(Array.from({ length: 70 }, () => openCompact(api, 'https://b.test/', { windowId: 42, index: 0 })));
  assert.equal(origins().length, 64);
  assert.deepEqual(origins().at(-1), { tabId: 249, popupId: 149, windowId: 42, index: 0 });
});

test('promotion mid-navigation moves the live tab home without splitting a group or reloading', async () => {
  const { api, calls, tab, origins } = fixture();
  await api.storage.session.set({ [ORIGINS_KEY]: [{ tabId: 9, popupId: 70, windowId: 42, index: 2 }, { tabId: 4, popupId: 71, windowId: 42, index: 0 }] });
  assert.equal((await compactHome(api, tab)).window.id, 42);
  // The committed URL changed and another load is pending: still the same page.
  Object.assign(tab, { url: 'https://a.test/next', pendingUrl: 'https://a.test/after' });
  const result = await promoteCompact(api, { ...tab, url: 'https://a.test/' });
  assert.deepEqual(result, { windowId: 42, index: 3 });
  assert.deepEqual(calls, [
    ['move', 9, { windowId: 42, index: 3 }],
    ['activate', 9, { active: true }],
    ['focus', 42, { focused: true }],
  ]);
  assert.deepEqual(origins(), [{ tabId: 4, popupId: 71, windowId: 42, index: 0 }]);
  // A load from about:blank has only a pending web URL.
  Object.assign(tab, { url: 'about:blank', pendingUrl: 'https://a.test/' });
  calls.length = 0;
  assert.deepEqual(await promoteCompact(api, tab), { windowId: 80, index: 0 });
  assert.deepEqual(calls, [['create', { tabId: 9, type: 'normal', focused: true }]]);
});

test('promotion refuses private, inactive, moved or non-compact tabs', async () => {
  const { api, calls, tab, windows } = fixture();
  await api.storage.session.set({ [ORIGINS_KEY]: [{ tabId: 9, popupId: 70, windowId: 42, index: 0 }] });
  const original = { ...tab };
  for (const change of [{ incognito: true }, { active: false }, { windowId: 71 }, { url: 'chrome://newtab/' }]) {
    Object.assign(tab, original, change);
    assert.equal(await promoteCompact(api, original), null);
  }
  Object.assign(tab, original);
  windows[70].type = 'normal';
  assert.equal(await promoteCompact(api, tab), null);
  windows[70] = { id: 70, type: 'popup', incognito: true };
  assert.equal(await promoteCompact(api, tab), null);
  assert.deepEqual(calls, []);
});

test('a closed, private or non-regular origin promotes into a new regular window', async () => {
  for (const home of [undefined, { id: 42, type: 'normal', incognito: true }, { id: 42, type: 'popup', incognito: false }]) {
    const { api, calls, tab, windows, origins } = fixture();
    windows[42] = home;
    await api.storage.session.set({ [ORIGINS_KEY]: [{ tabId: 9, popupId: 70, windowId: 42, index: 0 }] });
    assert.equal(await compactHome(api, tab), null);
    assert.deepEqual(await promoteCompact(api, tab), { windowId: 80, index: 0 });
    assert.deepEqual(calls, [['create', { tabId: 9, type: 'normal', focused: true }]]);
    assert.deepEqual(origins(), []);
  }
});

test('an origin that closes during the move falls back only while the tab stays in its popup', async () => {
  const { api, calls, tab } = fixture();
  await api.storage.session.set({ [ORIGINS_KEY]: [{ tabId: 9, popupId: 70, windowId: 42, index: 0 }] });
  api.tabs.move = async () => { throw new Error('Window closed'); };
  assert.deepEqual(await promoteCompact(api, tab), { windowId: 80, index: 0 });
  assert.deepEqual(calls, [['create', { tabId: 9, type: 'normal', focused: true }]]);
  calls.length = 0;
  await api.storage.session.set({ [ORIGINS_KEY]: [{ tabId: 9, popupId: 70, windowId: 42, index: 0 }] });
  let moved = false;
  api.tabs.move = async () => { moved = true; throw new Error('Ambiguous'); };
  const get = api.tabs.get;
  api.tabs.get = async () => (moved ? { ...tab, windowId: 55 } : get());
  assert.equal(await promoteCompact(api, tab), null);
  assert.deepEqual(calls, []);
});

test('a routed popup follows the source tab after reordering and falls back after closure', async () => {
  for (const present of [true, false]) {
    const { api, windows, tab } = fixture();
    await api.storage.session.set({ [ORIGINS_KEY]: [
      { tabId: 9, popupId: 70, windowId: 42, sourceId: 24, index: 1 },
    ] });
    if (present) windows[42].tabs[3].id = 24;
    assert.deepEqual(await promoteCompact(api, tab), { windowId: 42, index: present ? 4 : 1 });
  }
});

test('a routed popup follows a live source moved to another regular window', async () => {
  const { api, windows, tab } = fixture();
  const source = { id: 24, incognito: false, windowId: 81 };
  windows[81] = { id: 81, type: 'normal', incognito: false, tabs: [{ id: 5 }, source] };
  api.tabs.get = async id => id === source.id ? source : tab;
  await api.storage.session.set({ [ORIGINS_KEY]: [
    { tabId: 9, popupId: 70, windowId: 42, sourceId: 24, index: 1 },
  ] });
  assert.equal((await compactHome(api, tab)).window.id, 81);
  windows[81].incognito = true;
  assert.equal((await compactHome(api, tab)).window.id, 42);
  windows[81].incognito = false;
  delete windows[42];
  assert.deepEqual(await promoteCompact(api, tab), { windowId: 81, index: 2 });
});
