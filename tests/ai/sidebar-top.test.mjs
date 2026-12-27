import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

// The toolbar's buttons at the top of the sidebar, for the address-in-sidebar
// setting. Clicks in the title bar band also need the compiled browser.
const suite = browserSuite();

// macOS window controls: 60×14 at 10,10, which the native side reports as a band
// 30 high with 84 taken at the start.
const CONTROLS = { x: 10, y: 10, right: 70, bottom: 24 };

test('the sidebar carries the toolbar’s buttons beside the window controls', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 245, height: 640 }, deviceScaleFactor: 2 });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(6000);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.addInitScript(() => {
    Object.assign(chrome.breezerPrivate, { queryOmnibox: async () => ({ revision: 1, done: true, matches: [] }), openOmnibox: async () => {} });
    for (const name of ['goBack', 'goForward', 'reload']) chrome.tabs[name] = async (...args) => { fx.calls.push([name, ...args]); };
    chrome.runtime.sendMessage = async message => {
      fx.calls.push(['message', message]);
      return message.type === 'assistant-ready' ? Boolean(fx.assistant) : undefined;
    };
  });
  // An installed build, where the assistant is optional.
  await page.route('**/assistant-build.js', route => route.fulfill({
    contentType: 'text/javascript', body: "export const ASSISTANT_BUILD = { bytes: 1, sha256: 'test' };",
  }));
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  const top = page.locator('#sidebar-top');
  await top.waitFor();
  const setBand = (height, x) => page.evaluate(([height, x]) => {
    const { style } = document.getElementById('sidebar');
    style.setProperty('--titlebar-h', `${height}px`);
    style.setProperty('--titlebar-x', `${x}px`);
    document.getElementById('lights')?.remove();
    if (!x) return;
    const lights = document.createElement('div');
    lights.id = 'lights';
    lights.style.cssText = 'position:fixed;left:10px;top:10px;display:flex;gap:9px;z-index:99;pointer-events:none';
    lights.innerHTML = ['#ff5f57', '#febc2e', '#28c840'].map(color => `<i style="width:14px;height:14px;border-radius:50%;background:${color}"></i>`).join('');
    document.body.append(lights);
  }, [height, x]);
  const boxes = () => top.locator('button').evaluateAll(nodes => nodes.map(node => {
    const { x, y, right, bottom } = node.getBoundingClientRect();
    return { x, y, right, bottom, region: getComputedStyle(node).getPropertyValue('-webkit-app-region') };
  }));
  const names = () => page.evaluate(() => fx.calls.map(([name]) => name));

  // Beside the window controls: level with them and clear of them.
  await setBand(30, 84);
  for (const box of await boxes()) {
    assert.equal((box.y + box.bottom) / 2, (CONTROLS.y + CONTROLS.bottom) / 2);
    assert.ok(box.x >= 84 && box.right <= 245, `button at ${box.x}–${box.right}`);
    assert.equal(box.region, 'no-drag');
  }
  assert.ok((await page.locator('#sidebar-address').boundingBox()).y < 50, 'the address sits right below');

  // Breezer AI shows once it is installed.
  const assistant = page.getByRole('button', { name: 'Breezer AI' });
  assert.equal(await assistant.isVisible(), false);
  await page.evaluate(() => { fx.assistant = true; return chrome.storage.local.set({ 'breezer.assistant.component.v1': { sha256: 'test' } }); });
  await assistant.waitFor();
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-top.png' });

  const active = await page.evaluate(() => fx.tabs.find(tab => tab.windowId === 7 && tab.active).id);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Forward', exact: true }).click();
  await page.getByRole('button', { name: 'Reload', exact: true }).click({ modifiers: ['Shift'] });
  await assistant.click();
  await page.waitForFunction(() => fx.calls.some(([, message]) => message?.type === 'toggle-assistant'));
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => ['goBack', 'goForward', 'reload'].includes(name))),
    [['goBack', active], ['goForward', active], ['reload', active, { bypassCache: true }]]);
  assert.equal(await page.evaluate(() => fx.calls.find(([, message]) => message?.type === 'toggle-assistant')[1].tab.id), active);

  // The sidebar button pins a floating sidebar, or hides one that takes space.
  const toggle = page.getByRole('button', { name: 'Show or hide the sidebar' });
  const change = async appearance => {
    await page.evaluate(value => { Object.assign(fx.appearance, value); fx.calls.length = 0; }, appearance);
    await toggle.click();
    await page.waitForFunction(() => fx.calls.some(([name]) => name === 'setAppearance'));
    return page.evaluate(() => fx.calls.find(([name]) => name === 'setAppearance')[1]);
  };
  assert.deepEqual(await change({ frameless: true, alwaysShowSidebar: false }), { alwaysShowSidebar: true });
  assert.deepEqual(await change({ frameless: true, alwaysShowSidebar: true }), { alwaysShowSidebar: false });
  assert.deepEqual(await change({ frameless: false, sidebarMode: 'expanded' }), { sidebarMode: 'autoHide' });
  assert.deepEqual(await change({ frameless: false, sidebarMode: 'autoHide' }), { sidebarMode: 'expanded' });

  // Narrow sidebars move the buttons below the window controls.
  for (const width of [200, 90, 56]) {
    await page.setViewportSize({ width, height: 640 });
    for (const box of await boxes()) {
      assert.ok(box.y >= CONTROLS.bottom, `${width}: button at ${box.y}`);
      assert.ok(box.x >= 0 && box.right <= width, `${width}: button at ${box.x}–${box.right}`);
    }
    await captureScreenshot(page, { path: `${evidenceDir()}/sidebar-top-${width}.png` });
  }

  // Fullscreen has no window controls to clear.
  await page.setViewportSize({ width: 245, height: 640 });
  await setBand(0, 0);
  const [first] = await boxes();
  assert.ok(first.x < 12 && first.y >= 0 && first.y < 6);
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-top-fullscreen.png' });

  // With the toolbar back, the sidebar carries none of it.
  await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { sidebarSearch: false } }));
  await top.waitFor({ state: 'hidden' });
  assert.equal(await assistant.isVisible(), false);
  assert.ok(!(await names()).includes('goBack'));
});
