import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  MUTED_SITES_KEY, SITE_MUTE_MESSAGE, normalizeSites, registerSiteMute, setSiteMuted, siteOf,
} from '../../features/ai/extension/media-tools-sites.js';

function event() {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    fire: (...args) => [...listeners].map(fn => fn(...args)),
    get size() { return listeners.size; },
  };
}

function area(onChanged) {
  const data = {};
  return {
    data, onChanged,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: data[key], newValue: structuredClone(value) };
        data[key] = structuredClone(value);
      }
      onChanged?.fire(changes);
    },
    async remove(key) {
      if (!(key in data)) return;
      const oldValue = data[key];
      delete data[key];
      onChanged?.fire({ [key]: { oldValue } });
    },
  };
}

function fakeBrowser() {
  const tabs = new Map();
  const updates = [];
  const api = {
    runtime: { id: 'ext', onStartup: event(), onInstalled: event(), onMessage: event() },
    storage: { local: area(event()), session: area() },
    tabs: {
      onCreated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event(),
      async query() { return [...tabs.values()].map(tab => structuredClone(tab)); },
      async get(id) { return structuredClone(tabs.get(id)); },
      async update(id, { muted }) {
        const tab = tabs.get(id);
        updates.push([id, muted]);
        tab.mutedInfo = muted ? { muted, reason: 'extension', extensionId: 'ext' } : { muted: false };
        api.tabs.onUpdated.fire(id, { mutedInfo: tab.mutedInfo }, structuredClone(tab));
        return structuredClone(tab);
      },
    },
  };
  const open = (id, url, extra = {}) => {
    const tab = { id, url, incognito: false, mutedInfo: { muted: false }, ...extra };
    tabs.set(id, tab);
    api.tabs.onCreated.fire(structuredClone(tab));
    return tab;
  };
  const navigate = (id, url) => {
    const tab = tabs.get(id);
    tab.url = url;
    api.tabs.onUpdated.fire(id, { url, status: 'loading' }, structuredClone(tab));
  };
  const userMute = (id, muted) => {
    const tab = tabs.get(id);
    tab.mutedInfo = { muted, reason: 'user' };
    api.tabs.onUpdated.fire(id, { mutedInfo: tab.mutedInfo }, structuredClone(tab));
  };
  const settle = async () => { for (let i = 0; i < 20; i++) await setImmediate(); };
  const muted = id => tabs.get(id).mutedInfo.muted;
  return { api, tabs, updates, open, navigate, userMute, settle, muted };
}

test('sites are hosts of http and https pages only', () => {
  assert.equal(siteOf('https://Music.Example.com:8443/a?b'), 'music.example.com');
  assert.equal(siteOf('http://127.0.0.1:9/'), '127.0.0.1');
  for (const url of ['file:///a', 'chrome://newtab/', 'about:blank', 'data:text/html,x', 'nonsense', undefined]) {
    assert.equal(siteOf(url), '');
  }
  assert.deepEqual(normalizeSites(['b.test', 'a.test', 'b.test', 'Bad Host', 7, '', 'a.test/path']), ['a.test', 'b.test']);
  assert.deepEqual(normalizeSites('a.test'), []);
});

test('setSiteMuted adds and removes one host and clears the key when empty', async () => {
  const storage = area(event());
  assert.equal(await setSiteMuted(storage, 'https://a.test/x', true), 'a.test');
  await setSiteMuted(storage, 'https://b.test/', true);
  await setSiteMuted(storage, 'https://a.test/y', true);
  assert.deepEqual(storage.data[MUTED_SITES_KEY], ['a.test', 'b.test']);
  await setSiteMuted(storage, 'https://a.test/', false);
  await setSiteMuted(storage, 'https://b.test/', false);
  assert.equal(MUTED_SITES_KEY in storage.data, false);
  await assert.rejects(setSiteMuted(storage, 'chrome://settings', true), /Only websites/);
});

test('Mute Site covers open, new and navigated tabs and releases only its own mutes', async () => {
  const b = fakeBrowser();
  registerSiteMute(b.api);
  b.open(1, 'https://music.test/a');
  b.open(2, 'https://music.test/b');
  b.open(3, 'https://other.test/');
  b.open(4, 'https://music.test/c', { mutedInfo: { muted: true, reason: 'user' } });
  b.open(5, 'https://music.test/private', { incognito: true });
  await b.settle();
  assert.deepEqual(b.updates, [], 'nothing is muted until a site is chosen');

  await setSiteMuted(b.api.storage.local, 'https://music.test/', true);
  await b.settle();
  assert.deepEqual([1, 2, 3, 4, 5].map(b.muted), [true, true, false, true, false]);

  b.open(6, 'https://music.test/new');
  b.navigate(3, 'https://music.test/from-other');
  await b.settle();
  assert.equal(b.muted(6), true);
  assert.equal(b.muted(3), true);

  // Leaving the site restores sound for a tab this feature muted.
  b.navigate(2, 'https://other.test/');
  await b.settle();
  assert.equal(b.muted(2), false);

  // A tab the user unmutes on a muted site stays audible while it stays there.
  b.userMute(1, false);
  await b.settle();
  b.navigate(1, 'https://music.test/next');
  await b.settle();
  assert.equal(b.muted(1), false);

  await setSiteMuted(b.api.storage.local, 'https://music.test/', false);
  await b.settle();
  assert.deepEqual([1, 2, 3, 4, 6].map(b.muted), [false, false, false, true, false],
    'the user-muted tab keeps its own mute');
  assert.equal('breezer.media.siteMutedTabs' in b.api.storage.session.data, false);
});

test('a restarted worker and a new browser session keep the muted site', async () => {
  const b = fakeBrowser();
  b.api.storage.local.data[MUTED_SITES_KEY] = ['music.test'];
  b.tabs.set(1, { id: 1, url: 'https://music.test/', incognito: false, mutedInfo: { muted: false } });
  b.tabs.set(2, { id: 2, url: 'https://other.test/', incognito: false, mutedInfo: { muted: false } });
  registerSiteMute(b.api);
  b.api.runtime.onStartup.fire();
  await b.settle();
  assert.deepEqual([b.muted(1), b.muted(2)], [true, false]);
  assert.deepEqual(b.api.storage.session.data['breezer.media.siteMutedTabs'], { 1: 'music.test' });

  // A fresh worker reads ownership back from session storage.
  const again = { ...b.api, tabs: { ...b.api.tabs, onUpdated: event(), onCreated: event() },
    storage: { ...b.api.storage, local: { ...b.api.storage.local, onChanged: event() } } };
  registerSiteMute(again);
  const tab = b.tabs.get(1);
  tab.url = 'https://other.test/';
  again.tabs.onUpdated.fire(1, { url: tab.url }, structuredClone(tab));
  await b.settle();
  assert.equal(b.muted(1), false);
});

test('idle tab updates do no storage work when no site is muted', async () => {
  const b = fakeBrowser();
  let reads = 0;
  for (const name of ['local', 'session']) {
    const get = b.api.storage[name].get;
    b.api.storage[name].get = key => { reads++; return get(key); };
  }
  registerSiteMute(b.api);
  b.open(1, 'https://a.test/');
  await b.settle();
  const afterLoad = reads;
  for (let i = 0; i < 50; i++) b.navigate(1, 'https://a.test/' + i);
  await b.settle();
  assert.equal(reads, afterLoad);
  assert.deepEqual(b.updates, []);
});

test('the media panel message is accepted only from a live top-level website document', async () => {
  const b = fakeBrowser();
  registerSiteMute(b.api);
  const url = 'https://music.test/watch';
  const tab = { id: 9, url, incognito: false };
  const sender = { id: 'ext', tab, frameId: 0, documentLifecycle: 'active', url, origin: 'https://music.test' };
  const send = (message, changes = {}) => new Promise(resolve => {
    const [kept] = b.api.runtime.onMessage.fire(message, { ...sender, ...changes }, resolve);
    if (kept !== true) resolve(undefined);
  });
  for (const changes of [
    { id: 'other' }, { frameId: 2 }, { documentLifecycle: 'prerender' }, { tab: { ...tab, incognito: true } },
    { url: 'https://music.test/elsewhere' }, { origin: 'https://evil.test' },
    { url: 'file:///x', tab: { ...tab, url: 'file:///x' } },
  ]) assert.equal(await send({ type: SITE_MUTE_MESSAGE, muted: true }, changes), undefined);
  assert.equal(await send({ type: SITE_MUTE_MESSAGE, muted: 'yes' }), undefined);
  assert.equal(await send({ type: 'other', muted: true }), undefined);
  assert.equal(MUTED_SITES_KEY in b.api.storage.local.data, false);
  assert.deepEqual(await send({ type: SITE_MUTE_MESSAGE, muted: true }), { site: 'music.test' });
  assert.deepEqual(b.api.storage.local.data[MUTED_SITES_KEY], ['music.test']);
});

// Web Locks in the shape navigator.locks provides: one holder per name, FIFO.
function fakeLocks() {
  const tails = new Map();
  return {
    request(name, task) {
      const result = (tails.get(name) || Promise.resolve()).then(() => task());
      tails.set(name, result.catch(() => {}));
      return result;
    },
  };
}

// Storage whose calls yield, as chrome.storage does across processes.
function slowArea() {
  const storage = area(event());
  const { get, set } = storage;
  storage.get = async key => { await setImmediate(); return get(key); };
  storage.set = async values => { await setImmediate(); return set(values); };
  return storage;
}

test('concurrent Mute Site writers from several windows keep every site', async () => {
  const unlocked = slowArea();
  await Promise.all(['a', 'b', 'c'].map(name => setSiteMuted(unlocked, `https://${name}.test/`, true, { locks: null })));
  assert.notDeepEqual(unlocked.data[MUTED_SITES_KEY], ['a.test', 'b.test', 'c.test'], 'the fixture reproduces the race');

  const storage = slowArea();
  const locks = fakeLocks();
  await Promise.all(['a', 'b', 'c'].map(name => setSiteMuted(storage, `https://${name}.test/`, true, { locks })));
  assert.deepEqual(storage.data[MUTED_SITES_KEY], ['a.test', 'b.test', 'c.test']);
  await Promise.all([
    setSiteMuted(storage, 'https://a.test/', false, { locks }),
    setSiteMuted(storage, 'https://d.test/', true, { locks }),
    setSiteMuted(storage, 'https://c.test/', false, { locks }),
  ]);
  assert.deepEqual(storage.data[MUTED_SITES_KEY], ['b.test', 'd.test']);
  // A failed write releases the lock for the next caller.
  const failing = slowArea();
  failing.set = async () => { throw new Error('quota'); };
  await assert.rejects(setSiteMuted(failing, 'https://a.test/', true, { locks }), /quota/);
  assert.equal(await setSiteMuted(storage, 'https://e.test/', true, { locks }), 'e.test');
});

test('a tab closing during a sweep does not stop the rest of the site from muting', async () => {
  const b = fakeBrowser();
  registerSiteMute(b.api);
  for (const id of [1, 2, 3]) b.open(id, `https://music.test/${id}`);
  await b.settle();
  // The query result still lists tab 2, but it closes before its update.
  const query = b.api.tabs.query;
  b.api.tabs.query = async () => {
    const tabs = await query();
    b.tabs.delete(2);
    return tabs;
  };
  const update = b.api.tabs.update;
  b.api.tabs.update = async (id, change) => {
    if (!b.tabs.has(id)) throw new Error(`No tab with id: ${id}.`);
    return update(id, change);
  };
  await setSiteMuted(b.api.storage.local, 'https://music.test/', true);
  await b.settle();
  assert.deepEqual([b.muted(1), b.muted(3)], [true, true]);
  assert.deepEqual(b.api.storage.session.data['breezer.media.siteMutedTabs'], { 1: 'music.test', 3: 'music.test' });

  // The same holds when unmuting, and a replacement that vanished is skipped.
  b.tabs.set(4, { id: 4, url: 'https://music.test/4', incognito: false, mutedInfo: { muted: false } });
  b.api.tabs.get = async id => { throw new Error(`No tab with id: ${id}.`); };
  b.api.tabs.onReplaced.fire(5, 1);
  b.open(4, 'https://music.test/4');
  await b.settle();
  assert.equal(b.muted(4), true, 'later events still run after a failed replacement lookup');
  b.api.tabs.query = async () => { const tabs = await query(); b.tabs.delete(3); return tabs; };
  await setSiteMuted(b.api.storage.local, 'https://music.test/', false);
  await b.settle();
  assert.equal(b.muted(4), false);
  assert.equal('breezer.media.siteMutedTabs' in b.api.storage.session.data, false);
});
