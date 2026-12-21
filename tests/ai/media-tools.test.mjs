import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { AUTO_PIP_PREFIX, autoPipSite, registerMediaTools } from '../../features/ai/extension/media-tools.js';

test('PiP reports belong to the sending top-level document, including in background tabs', async () => {
  const event = () => ({ addListener(fn) { this.fire = fn; } });
  const onMessage = event();
  const onUpdated = event();
  const data = {};
  registerMediaTools({
    contextMenus: { onClicked: event() },
    runtime: { id: 'extension', onInstalled: event(), onMessage },
    tabs: { onUpdated, onRemoved: event() },
    storage: { session: {
      async get() { return structuredClone(data); },
      async set(values) { Object.assign(data, structuredClone(values)); },
      async remove(key) { delete data[key]; },
    } },
  });
  const origin = 'https://player.example';
  const url = origin + '/private?token=secret';
  const tab = { id: 4, url, active: false, incognito: false };
  const sender = { id: 'extension', tab, frameId: 0, documentId: 'one', documentLifecycle: 'active', url, origin };
  const type = 'breezer.media.pip';
  const report = (changes, active = true) => onMessage.fire({ type, active, tabId: 99 }, { ...sender, ...changes });
  for (const changes of [
    { id: 'other' }, { frameId: 1 }, { documentId: '' }, { documentLifecycle: 'cached' },
    { tab: undefined }, { tab: { ...tab, incognito: true } }, { tab: { ...tab, id: -1 } },
    { url: origin + '/other' }, { origin: 'null' }, { url: 'file:///a', tab: { ...tab, url: 'file:///a' } },
  ]) report(changes);
  report({}, 'true');
  await setImmediate();
  assert.deepEqual(data, {});
  report({});
  report({ documentId: 'two' });
  report({}, false);
  await setImmediate();
  assert.deepEqual(data, { [type]: { 4: 'two' } });
  onUpdated.fire(4, { discarded: true });
  await setImmediate();
  assert.deepEqual(data, {});
});

test('automatic float sites are http and https hosts without credentials', () => {
  assert.equal(autoPipSite('https://video.example:8443/watch?v=1'), 'https://video.example');
  assert.equal(autoPipSite('http://LOCALHOST/a'), 'http://localhost');
  for (const value of ['file:///a', 'chrome://settings', 'https://user:pw@video.example/', 'https://[::1]/', 'nope', null]) {
    assert.equal(autoPipSite(value), null, String(value));
  }
});

test('the page menu requests one site inside the click and registers only approved, granted sites', async () => {
  const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); this.fire = (...args) => this.listeners.map(fn => fn(...args)); } });
  const local = {}, granted = new Set(), log = [];
  let registered = null;
  const onChanged = event();
  const api = {
    runtime: { id: 'extension', onInstalled: event(), onStartup: event(), onMessage: event() },
    tabs: { onUpdated: event(), onRemoved: event(), onActivated: event(), async get() { return tab; }, async query() { return [tab]; }, async update() {} },
    windows: { onFocusChanged: event() },
    storage: {
      onChanged,
      session: { async get() { return {}; }, async set() {}, async remove() {} },
      local: {
        onChanged: event(),
        async getKeys() { return Object.keys(local); },
        async get(keys) { return Object.fromEntries([keys].flat().filter(key => key in local).map(key => [key, local[key]])); },
        async set(values) { Object.assign(local, values); onChanged.fire(Object.fromEntries(Object.keys(values).map(key => [key, {}])), 'local'); },
        async remove(keys) { [keys].flat().forEach(key => delete local[key]); onChanged.fire(Object.fromEntries([keys].flat().map(key => [key, {}])), 'local'); },
      },
    },
    permissions: {
      onRemoved: event(),
      async contains({ origins }) { return origins.every(origin => granted.has(origin)); },
      request({ origins }) { log.push(['request', ...origins]); return Promise.resolve(allow && (origins.forEach(origin => granted.add(origin)), true)); },
    },
    scripting: {
      async getRegisteredContentScripts() { return registered ? [registered] : []; },
      async registerContentScripts([script]) { registered = script; },
      async updateContentScripts([script]) { registered = script; },
      async unregisterContentScripts() { registered = null; },
      async executeScript(details) {
        if (details.func) return [{ frameId: 0, result: tab.url, documentId: 'original' }];
        log.push(['inject', details.target.tabId, ...details.files, details.target.documentIds]);
      },
    },
    contextMenus: { onClicked: event(), remove(id, done) { done(); }, create(item, done) { done?.(); }, update(id, value, done) { log.push(['menu', value.checked]); done?.(); } },
  };
  let allow = true;
  const tab = { id: 7, url: 'https://video.example:8443/watch', active: true, incognito: false };
  registerMediaTools(api);
  const click = (checked, target = tab, frameId = 0) => api.contextMenus.onClicked.fire(
    { menuItemId: 'breezer-media-autopip', checked, frameId, pageUrl: target.url }, target)[0];
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));

  for (const [target, frameId] of [[{ ...tab, incognito: true }, 0], [tab, 1], [{ ...tab, url: 'file:///a' }, 0]]) {
    await click(true, target, frameId);
  }
  assert.deepEqual(log.filter(([kind]) => kind === 'request'), []);

  await click(true, { ...tab, active: false });
  await api.contextMenus.onClicked.fire({
    menuItemId: 'breezer-media-autopip', checked: true, frameId: 0, pageUrl: 'https://stale.test/',
  }, tab)[0];
  assert.deepEqual(log.filter(([kind]) => kind === 'request'), []);

  allow = false;
  const declined = click(true);
  assert.deepEqual(log.at(-1), ['request', 'https://video.example/*'], 'requested before any await');
  await declined;
  await settle();
  assert.deepEqual(local, {});
  assert.equal(registered, null);

  allow = true;
  const interrupted = click(true);
  api.tabs.onUpdated.fire(tab.id, { status: 'loading' }, tab);
  await interrupted;
  await settle();
  assert.deepEqual(local, {}, 'a reload at the same URL cancels the pending decision');
  assert.equal(registered, null);
  assert.equal(log.some(entry => entry[0] === 'inject'), false);

  const approved = click(true);
  assert.deepEqual(log.at(-1), ['request', 'https://video.example/*']);
  await approved;
  await settle();
  assert.deepEqual(local, { [AUTO_PIP_PREFIX + 'https://video.example']: true });
  assert.deepEqual(registered.matches, ['https://video.example/*']);
  assert.deepEqual(registered.js, ['media-tools-autopip.js']);
  assert.deepEqual(log.find(entry => entry[0] === 'inject'), ['inject', 7, 'media-tools-autopip.js', ['original']]);
  assert.deepEqual(log.filter(([kind]) => kind === 'menu').at(-1), ['menu', true]);

  // A stored approval without a grant is dropped, and a later grant does not revive it.
  granted.clear();
  api.permissions.onRemoved.fire({ origins: ['https://video.example/*'] });
  await settle();
  assert.deepEqual(local, {});
  assert.equal(registered, null);
  granted.add('https://video.example/*');
  api.runtime.onStartup.fire();
  await settle();
  assert.equal(registered, null);

  // Unchecking removes the approval and the panel's own preference for the origin.
  await click(true);
  await settle();
  local['breezerAutoPip:https://video.example:8443'] = true;
  await click(false);
  await settle();
  assert.deepEqual(local, {});
  assert.equal(registered, null);
  assert.deepEqual(log.filter(([kind]) => kind === 'menu').at(-1), ['menu', false]);
});

test('a stale page-menu checkbox after a fast tab switch never requests the newly active site', async () => {
  const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); this.fire = (...args) => this.listeners.map(fn => fn(...args)); } });
  const requests = [];
  let active = { id: 1, url: 'https://first.test/watch', active: true, incognito: false };
  let delayMenu = null;
  const api = {
    runtime: { id: 'extension', onInstalled: event(), onStartup: event(), onMessage: event() },
    tabs: { onUpdated: event(), onRemoved: event(), onActivated: event(), async get() { return active; }, async query() { return [active]; } },
    windows: { onFocusChanged: event() },
    storage: {
      onChanged: event(), session: { async get() { return {}; }, async set() {}, async remove() {} },
      local: { onChanged: event(), async getKeys() { return []; }, async get() { return {}; }, async set() {}, async remove() {} },
    },
    permissions: { onRemoved: event(), async contains() { return false; }, request({ origins }) { requests.push(...origins); return Promise.resolve(false); } },
    scripting: { async getRegisteredContentScripts() { return []; }, async registerContentScripts() {} },
    contextMenus: {
      onClicked: event(), remove(id, done) { done(); }, create(item, done) { done?.(); },
      update(id, value, done) { if (delayMenu) delayMenu.push(done); else done(); },
    },
  };
  registerMediaTools(api);
  const click = (tab, wasChecked = false) => api.contextMenus.onClicked.fire(
    { menuItemId: 'breezer-media-autopip', checked: !wasChecked, wasChecked, frameId: 0, pageUrl: tab.url }, tab)[0];
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  api.runtime.onInstalled.fire();
  await settle();

  // The menu still shows first.test when the user reaches the second tab.
  active = { id: 2, url: 'https://second.test/watch', active: true, incognito: false };
  await click(active);
  assert.deepEqual(requests, [], 'the label named another site');

  // The switch is known but Chrome has not applied the redraw yet.
  delayMenu = [];
  api.tabs.onActivated.fire({ tabId: 2 });
  await settle();
  await Promise.race([click(active), settle()]);
  assert.deepEqual(requests, [], 'a pending redraw makes the shown state unknown');
  const waiting = delayMenu;
  delayMenu = null;
  waiting.forEach(done => done());
  await settle();

  // A checkbox that showed a different state from the stored one is stale too.
  await click(active, true);
  assert.deepEqual(requests, []);
  await settle();

  await click(active);
  assert.deepEqual(requests, ['https://second.test/*'], 'the redrawn checkbox for this site is honoured');
});
