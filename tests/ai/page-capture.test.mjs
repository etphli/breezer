import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPageCapture, selectCapture } from '../../features/ai/extension/page-capture.js';

const menu = 'breezer-page-capture';
const tab = { id: 7, active: true, windowId: 2, url: 'https://example.test/' };
function fixture() {
  const created = [], removed = [], calls = [], previews = [];
  let install, click, message;
  const api = {
    contextMenus: {
      remove(id, done) { removed.push(id); done(); },
      create(item) { created.push(item); },
      onClicked: { addListener(fn) { click = fn; } },
    },
    runtime: {
      id: 'fixture', getURL: path => 'chrome-extension://fixture/' + path,
      onInstalled: { addListener(fn) { install = fn; } },
      onMessage: { addListener(fn) { message = fn; } },
    },
    tabs: { get: async () => tab },
    scripting: { async executeScript({ target, func }) {
      calls.push(target);
      return [{ documentId: 'original', result: func === selectCapture ?
        { width: 800, height: 600, ratio: 2, x: 0, y: 0, zoom: 1 } : true }];
    } },
    debugger: {
      async attach() { calls.push('attach'); },
      async detach() { calls.push('detach'); },
      async sendCommand(_, method, params) {
        calls.push(method);
        if (method === 'Page.getLayoutMetrics') return { cssContentSize: api.size };
        api.clip = params.clip;
        return { data: 'local-png' };
      },
    },
    windows: { async create({ url }) { previews.push(url); } },
    size: { x: 0, y: 0, width: 1000, height: 12000 },
  };
  registerPageCapture(api);
  function read(sender = {}) {
    let payload;
    message({ type: menu }, { url: previews.at(-1), id: api.runtime.id, tab: { id: 21 }, frameId: 0, ...sender }, value => { payload = value; });
    return payload;
  }
  return { api, calls, previews, read, install, created, removed,
    capture: (current = tab, id = menu + '-full', info = {}) => click({ menuItemId: id, pageUrl: current.url, ...info }, current) };
}

test('installs only the capture subtree and ignores unrelated clicks and restricted tabs', async () => {
  const f = fixture();
  f.install();
  assert.deepEqual(f.removed, [menu]);
  assert.deepEqual(f.created.map(item => item.id), [menu, ...['visible', 'region', 'element', 'full'].map(mode => menu + '-' + mode)]);
  for (const item of f.created.slice(1)) {
    assert.equal(item.parentId, menu);
    assert.deepEqual(item.documentUrlPatterns, ['https://*/*', 'http://*/*']);
  }
  await f.capture(tab, 'breezer-translate');
  await f.capture(tab, undefined, { frameId: 8 });
  await f.capture(tab, undefined, { pageUrl: 'https://other.test/' });
  await f.capture(tab, undefined, { pageUrl: undefined });
  for (const change of [{ active: false }, { incognito: true }, { pendingUrl: tab.url }, { url: 'chrome://settings' }, { url: 'file:///private' }]) {
    await f.capture({ ...tab, ...change });
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.previews, []);
});

test('bounds raster size, pins document checks and releases the image to its preview once', async () => {
  const f = fixture();
  await f.capture();
  assert.ok(f.api.clip.scale > 0 && f.api.clip.scale <= 1 / 2);
  assert.equal(f.calls.at(-1), 'detach');
  for (const target of f.calls.slice(1).filter(value => typeof value === 'object')) {
    assert.deepEqual(target, { tabId: 7, documentIds: ['original'] });
  }
  assert.equal(f.read({ url: tab.url }), undefined);
  assert.equal(f.read({ id: 'other' }), undefined);
  assert.equal(f.read({ frameId: 8 }), undefined);
  assert.equal(f.read({ tab: { incognito: true } }), undefined);
  assert.deepEqual(f.read(), { data: 'local-png' });
  assert.equal(f.read(), undefined);
});

test('extreme pages fail before rasterization and detach', async () => {
  const f = fixture();
  f.api.size.height = 1000000;
  await f.capture();
  assert.ok(!f.calls.includes('Page.captureScreenshot'));
  assert.equal(f.calls.at(-1), 'detach');
  assert.match(f.read().error, /too large/);
});

test('discards pixels on navigation and never detaches a debugger it did not attach', async () => {
  const f = fixture();
  f.api.tabs.get = async () => f.api.clip ? { ...tab, url: 'https://other.test/' } : tab;
  await f.capture();
  assert.ok(f.calls.includes('Page.captureScreenshot'));
  assert.equal(f.calls.at(-1), 'detach');
  assert.deepEqual(Object.keys(f.read()), ['error']);
  const busy = fixture();
  busy.api.debugger.attach = async () => { throw Error('busy'); };
  await busy.capture();
  assert.ok(!busy.calls.includes('detach'));
  assert.deepEqual(Object.keys(busy.read()), ['error']);
});
