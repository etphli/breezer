import test from 'node:test';
import assert from 'node:assert/strict';
import { installReleaseNotes, RELEASE_SEEN_KEY } from '../../features/ai/extension/release-notes.js';
import { RELEASE_PAGE_VERSION } from '../../features/ai/extension/release-info.js';
import { SETUP_KEY } from '../../features/ai/extension/setup-state.js';
import { STORE_KEY, WorkspaceStore, defaultStore } from '../../features/ai/extension/workspace-store.js';

const NOTES = 'chrome-extension://test/whats-new.html', SETUP = 'chrome-extension://test/workspace.html#/welcome';
const event = () => { const listeners = []; return { addListener: fn => listeners.push(fn), fire: (...args) => Promise.all(listeners.map(fn => fn(...args))) }; };
function fixture(data = {}, getAll = async () => [{ id: 7, type: 'normal', incognito: false }]) {
  const opened = [];
  const api = {
    runtime: { getURL: path => `chrome-extension://test/${path}`, onStartup: event(), onInstalled: event() },
    extension: { inIncognitoContext: false },
    windows: { getAll, onCreated: event() },
    tabs: { query: async () => [], create: async tab => { opened.push(tab); } },
    storage: { local: {
      get: async keys => structuredClone(Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]]))),
      set: async values => { Object.assign(data, structuredClone(values)); },
    } },
  };
  return { api, data, opened };
}

test('a direct upgrade from 1.0 with only a saved workspace gets the release notes, not setup', async () => {
  // 1.0 saved the workspace under this key; docs/workspace.md documents it.
  assert.equal(STORE_KEY, 'workspace.v1');
  const data = { [STORE_KEY]: { version: 1, rev: 4, spaces: [{ id: 'existing-space', name: 'Work', tone: 'mint', pinned: [] }], favorites: [] } };
  const f = fixture(data);
  await installReleaseNotes(f.api).check();
  assert.deepEqual(f.opened.map(tab => tab.url), [NOTES]);
  assert.equal(data[SETUP_KEY], undefined, 'setup is not started for a returning profile');
  assert.equal(data[RELEASE_SEEN_KEY], RELEASE_PAGE_VERSION);
});

test('an untouched default workspace written on first run still counts as a new profile', async () => {
  for (const store of [defaultStore(), { ...defaultStore(), rev: 1 }]) {
    const f = fixture({ [STORE_KEY]: store });
    await installReleaseNotes(f.api).check();
    assert.deepEqual(f.opened.map(tab => tab.url), [SETUP], JSON.stringify(store));
  }
  // The store itself is written only after a change, so first-run session
  // bookkeeping never writes workspace.v1.
  const data = {};
  const locks = { request: (_name, fn) => fn() };
  const area = values => ({ get: async keys => Object.fromEntries([keys].flat().filter(k => k in values).map(k => [k, values[k]])), set: async next => { Object.assign(values, next); } });
  const store = new WorkspaceStore({ storage: { local: area(data), session: area({}) }, locks, makeToken: () => 'session-1' });
  await store.transact(() => {});
  assert.equal(data[STORE_KEY], undefined);
});

test('a window opened while a check is reading windows gets its own follow-up check', async () => {
  let reads = 0, releaseFirst, firstStarted;
  const started = new Promise(resolve => { firstStarted = resolve; });
  const window = { id: 7, type: 'normal', incognito: false };
  const f = fixture({}, () => {
    if (reads++ > 0) return Promise.resolve([window]);
    return new Promise(resolve => { releaseFirst = resolve; firstStarted(); });
  });
  installReleaseNotes(f.api);
  await started;
  const created = f.api.windows.onCreated.fire(window);
  const again = f.api.windows.onCreated.fire(window); // a second trigger queues no extra check
  releaseFirst([]);
  await Promise.all([created, again]);
  assert.deepEqual(f.opened.map(tab => tab.url), [SETUP]);
  assert.equal(reads, 2, 'exactly one follow-up check ran');
  assert.equal(f.data[RELEASE_SEEN_KEY], RELEASE_PAGE_VERSION);
});
