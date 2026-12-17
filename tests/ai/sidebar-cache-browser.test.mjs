import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, skip } from './browser-test-utils.mjs';

const suite = browserSuite();
test('an open switcher releases replaced panes and unregisters on close', { skip }, async t => {
  const page = await (await suite.browser()).newPage();
  t.after(() => page.close());
  await page.goto(await suite.base() + '/workspace-store.js');
  const result = await page.evaluate(async () => {
    window.chrome ??= {};
    const { installTabSwitcher } = await import('./tab-switcher.js');
    const listeners = new Set();
    const event = { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) };
    window.chrome.tabs = { onRemoved: { addListener() {}, removeListener() {} }, onReplaced: event };
    const tabs = new Map(Array.from({ length: 100 }, (_, id) =>
      [id, { id, index: id, title: 'Page ' + id, url: 'https://example.com/', splitViewId: id >> 1 }]));
    const cycle = installTabSwitcher({ sidebar: document.body, state: { tabs } });
    cycle();
    const panel = document.querySelector('#tab-switcher');
    for (let id = 0; id < 100; id += 2) {
      tabs.delete(id);
      for (const listener of listeners) listener(id + 100, id);
    }
    const panes = panel.querySelectorAll('bdi').length;
    panel.hidePopover();
    return { panes, hidden: panel.querySelectorAll('bdi').length, listeners: listeners.size };
  });
  assert.deepEqual(result, { panes: 50, hidden: 0, listeners: 0 });
});
