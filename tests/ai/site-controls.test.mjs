import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSiteControls } from '../../features/ai/extension/site-controls.js';

function fixture() {
  const calls = { injections: [], tabs: [] };
  const event = key => ({ addListener(fn) { calls[key] = fn; } });
  registerSiteControls({
    runtime: { onInstalled: event('install'), onMessage: event('message') },
    contextMenus: {
      remove: (_, done) => done(), create: menu => { calls.menu = menu; }, onClicked: event('click'),
    },
    scripting: { executeScript: async options => calls.injections.push(options) },
    tabs: { create: async options => calls.tabs.push(options) },
  });
  calls.install();
  return calls;
}

const tab = { active: true, id: 7, windowId: 5, url: 'https://example.org:8080/path?utm_source=x&id=4' };

test('only an explicit web page invocation injects into the current top-level tab', () => {
  const calls = fixture();
  const info = { menuItemId: calls.menu.id, pageUrl: tab.url };
  assert.deepEqual(calls.menu.documentUrlPatterns, ['http://*/*', 'https://*/*']);
  calls.click({ ...info, menuItemId: 'something-else' }, tab);
  calls.click(info, { ...tab, active: false });
  calls.click(info, { ...tab, incognito: true });
  calls.click(info, { ...tab, url: 'https://example.org/changed' });
  calls.click({ ...info, pageUrl: 'chrome://settings/' }, { ...tab, url: 'chrome://settings/' });
  assert.deepEqual(calls.injections, []);
  calls.click(info, tab);
  assert.equal(calls.injections.length, 1);
  assert.deepEqual(calls.injections[0].target, { tabId: tab.id });
  assert.deepEqual(calls.injections[0].args, [tab.url, 'https://example.org:8080/path?id=4']);
});

test('only fixed settings destinations are available and the origin comes from the sender', async () => {
  const calls = fixture();
  const sender = { tab, url: tab.url, frameId: 0 };
  const message = { siteControls: 'permissions', url: 'https://other.example/' };
  for (const change of [{ frameId: 2 }, { tab: { ...tab, incognito: true } }, { url: 'file:///page' }]) {
    calls.message(message, { ...sender, ...change }, assert.fail);
  }
  calls.message({ siteControls: 'chrome://flags/' }, sender, assert.fail);
  assert.deepEqual(calls.tabs, []);
  for (const siteControls of ['permissions', 'extensions']) {
    assert.equal(await new Promise(reply => calls.message({ ...message, siteControls }, sender, reply)), true);
  }
  assert.deepEqual(calls.tabs.map(t => t.url), [
    'chrome://settings/content/siteDetails?site=https%3A%2F%2Fexample.org%3A8080', 'chrome://extensions/',
  ]);
});
