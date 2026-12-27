// Run with a packaged Breezer executable. Exercise the built-in sidebar in a fresh profile.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed } from './workspace-browser-fixture.mjs';

const executablePath = resolve(process.argv[2]);
const root = await mkdtemp(join(tmpdir(), 'breezer-preview-'));
const origin = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/';
let context;
try {
  context = await chromium.launchPersistentContext(root, {
    executablePath, headless: true, viewport: { width: 245, height: 740 },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  await page.goto(origin + 'browser-setup.html');
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '1.4.2');
  const store = seed().local['workspace.v1'];
  const model = store.spaces[0].pinned[0];
  model.open = false;
  model.children.push({ kind: 'entry', id: 'draft', title: 'Review notes', url: 'https://review.test/draft' });
  await page.evaluate(store => chrome.storage.local.set({ 'workspace.v1': store }), store);
  await page.goto(origin + 'workspace.html#/sidebar');

  const folder = page.locator('[data-key="f:f-design"]');
  const row = folder.locator('.folder-row');
  const search = page.locator('.folder-search input');
  const options = page.locator('#folder-results [role=option]');
  const selected = page.locator('#folder-results [aria-selected=true]');
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const screenshot = name => captureScreenshot(page, { path: join(evidenceDir(), name + '.png') });
  const collapsed = async () => assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await folder.focus();
  await row.hover();
  assert.equal(await search.count(), 0);
  await page.mouse.move(1, 1);
  await page.waitForTimeout(500);
  assert.equal(await search.count(), 0);
  await row.hover();
  await search.waitFor();
  assert.ok(await folder.evaluate(node => node.matches(':focus')));
  await page.keyboard.press('ArrowDown');
  assert.ok(await search.evaluate(node => node.matches(':focus')));
  assert.equal(await search.getAttribute('aria-activedescendant'), await selected.getAttribute('id'));
  assert.equal(await selected.getAttribute('title'), 'Sidebar spec\ndocs.breezer.dev/spec');
  assert.ok(await selected.locator('span').isVisible());
  assert.equal(await options.first().locator('span').isVisible(), false);
  await screenshot('preview-keyboard');
  await page.keyboard.press('Escape');
  assert.ok(await folder.evaluate(node => node.matches(':focus')));
  await collapsed();
  console.log('PASS hover cancellation, focus handoff, selected path and Escape');

  await folder.press('F4');
  await search.fill('/draft');
  assert.equal(await options.count(), 1);
  await search.press('Shift+F10');
  await item('Rename').waitFor();
  assert.ok(await item('Rename').evaluate(node => node.matches(':focus')));
  assert.equal(await item('Close tab').count(), 0);
  await screenshot('preview-actions');
  await page.keyboard.press('Enter');
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  assert.equal(await name.inputValue(), 'Review notes');
  await name.fill('Final review');
  await name.press('Enter');
  await page.waitForFunction(() => document.activeElement.matches('.folder'));
  await folder.press('/');
  await search.fill('Final review');
  await search.press('ContextMenu');
  await item('Unpin').click();
  await page.waitForFunction(async () => {
    const store = (await chrome.storage.local.get('workspace.v1'))['workspace.v1'];
    return store.spaces[0].pinned[0].children.length === 2;
  });
  await collapsed();
  console.log('PASS keyboard search, Shift+F10 rename, focus return and filtered unpin');

  await page.mouse.move(1, 1);
  await page.reload();
  await folder.press('/');
  assert.equal(await options.count(), 2);
  assert.equal(await options.last().getAttribute('title'), 'Sidebar spec\ndocs.breezer.dev/spec');
  await options.last().locator('small').click({ button: 'right' });
  await item('Remove from Design review').click();
  const pin = page.locator('#pinned > [data-key="e:e-spec"]');
  await pin.waitFor();
  await screenshot('moved');
  const label = await pin.getAttribute('aria-label');
  assert.match(label, /^Sidebar spec/);
  const pins = await page.evaluate(async () => (await chrome.storage.local.get('workspace.v1'))['workspace.v1'].spaces[0].pinned);
  assert.deepEqual(pins[0].children.map(child => child.id), ['e-figma']);
  assert.equal(pins[0].open, false);
  assert.equal(await page.evaluate(async () => (await chrome.tabs.query({})).some(tab => /^https?:/.test(tab.url))), false);
  await collapsed();
  console.log('PASS right-click moved only the pointed pin, without opening tabs or expanding the folder');

  const domains = async action => {
    await page.click('#organize-tabs');
    await item('Tab appearance…').click();
    await item(action + ' domains on hover').click();
  };
  await domains('Show');
  await row.click({ button: 'right' });
  await item('Disable folder previews').click();
  await page.mouse.move(1, 1);
  await page.reload();
  await row.hover();
  await page.waitForTimeout(550);
  assert.equal(await search.count(), 0);
  await row.click({ button: 'right' });
  await item('Search folder').click();
  await search.waitFor();
  await search.press('Escape');
  await pin.hover();
  assert.equal(await pin.getAttribute('title'), 'Sidebar spec\ndocs.breezer.dev');
  assert.equal(await pin.getAttribute('aria-label'), label);
  await domains('Hide');
  await page.locator('[data-key="e:e-spec"][title="Sidebar spec"]').waitFor();
  await row.click({ button: 'right' });
  await item('Enable folder previews').click();
  await page.mouse.move(1, 1);
  await row.hover();
  await search.waitFor();
  await collapsed();
  console.log('PASS hover opt-out, explicit search, re-enable and domain tooltip preferences across reload');
} finally {
  await context?.close();
  await rm(root, { recursive: true, force: true });
}
