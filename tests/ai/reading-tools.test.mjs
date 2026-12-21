import test from 'node:test';
import assert from 'node:assert/strict';
import { registerReadingTools } from '../../features/ai/extension/reading-tools.js';

test('reading menu registration owns only its IDs and targets the clicked document', async () => {
  const removed = [], menus = [], calls = [];
  let installed, clicked;
  const api = {
    runtime: { onInstalled: { addListener(fn) { installed = fn; } } },
    contextMenus: {
      remove(id, done) { removed.push(id); done(); },
      create(item) { menus.push(item); },
      onClicked: { addListener(fn) { clicked = fn; } },
    },
    permissions: { getAll: async () => ({ origins: [] }), onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    storage: { local: { get: async () => ({}), getKeys: async () => [] } },
    scripting: {
      getRegisteredContentScripts: async () => [],
      executeScript: async options => { calls.push(options); return [{ documentId: 'clicked' }]; },
    },
    tabs: { sendMessage: async (...args) => { calls.push(args); } },
  };
  assert.equal(registerReadingTools(api), undefined);
  installed();
  assert.deepEqual(removed, ['breezer-reading-reader', 'breezer-reading-hide', 'breezer-reading-settings']);
  assert.deepEqual(menus.map(menu => menu.id), removed);
  for (const menu of menus) assert.deepEqual(menu.documentUrlPatterns, ['http://*/*', 'https://*/*']);
  const tab = { id: 11, active: true, url: 'https://example.org/' };
  const info = { menuItemId: removed[0], pageUrl: tab.url };
  clicked({ menuItemId: 'breezer-translate' }, tab);
  clicked(info, { ...tab, incognito: true });
  clicked(info, { ...tab, url: 'chrome://settings' });
  clicked(info, undefined);
  clicked(info, { ...tab, active: false });
  clicked({ ...info, pageUrl: 'https://other.example/' }, tab);
  clicked({ ...info, frameId: 7 }, tab);
  assert.deepEqual(calls, []);
  clicked(info, tab);
  await Promise.resolve();
  assert.deepEqual(calls, [
    { target: { tabId: 11 }, files: ['reading-tools-content.js'], world: 'ISOLATED' },
    [11, { breezerReading: info.menuItemId, pageUrl: tab.url }, { documentId: 'clicked' }],
  ]);
});

test('automatic rules follow grants and revocation without removing translation access', async () => {
  const site = 'https://news.example';
  const hidden = 'breezer-reading-hidden:';
  const dark = 'breezer-reading-dark';
  const automatic = 'breezer-reading-automatic-dark';
  const global = ['http://*/*', 'https://*/*'];
  const prefs = { [dark]: true, [hidden + site]: ['#offer'] };
  const removed = [];
  let origins = [], scripts = [], added, revoked, changed, startup;
  registerReadingTools({
    runtime: {
      getManifest: () => ({ host_permissions: ['https://en.wikipedia.org/*'] }),
      onInstalled: { addListener() {} },
      onStartup: { addListener(fn) { startup = fn; } },
    },
    contextMenus: { onClicked: { addListener() {} } },
    permissions: {
      contains: async query => query.origins.every(origin => origins.includes(origin)),
      remove: async request => { removed.push(...request.origins); },
      onAdded: { addListener(fn) { added = fn; } },
      onRemoved: { addListener(fn) { revoked = fn; } },
    },
    storage: {
      local: {
        get: async () => prefs, getKeys: async () => Object.keys(prefs),
        set: async values => Object.assign(prefs, values), remove: async key => delete prefs[key],
      },
      onChanged: { addListener(fn) { changed = fn; } },
    },
    scripting: {
      getRegisteredContentScripts: async () => scripts,
      registerContentScripts: async value => { scripts = value; },
      updateContentScripts: async value => { scripts = value; },
      unregisterContentScripts: async () => { scripts = []; },
    },
  });
  const check = async expected => {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(scripts[0]?.matches ?? [], expected);
    assert.equal(Boolean(prefs[automatic]), expected === global);
  };
  startup();
  await check([]);
  origins = [site + '/*'];
  added();
  await check([]);
  prefs['breezer-reading-allowed:' + site] = true;
  added();
  await check(origins);
  origins = [...origins, ...global];
  added();
  await check([site + '/*']);
  prefs[automatic] = true;
  added();
  await check(global);
  origins = [site + '/*'];
  revoked();
  await check(origins);
  origins = [];
  revoked();
  await check([]);
  delete prefs[dark];
  delete prefs[hidden + site];
  changed({ [dark]: {}, [hidden + site]: {}, [hidden + 'https://en.wikipedia.org']: {},
    [hidden + 'http://localhost']: {}, [hidden + 'https://libretranslate.com']: {} }, 'local');
  await check([]);
  assert.deepEqual(removed, []);
});
