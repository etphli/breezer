import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(t, extra = 0, width = 235, edit) {
  const initial = seed();
  const model = initial.local['workspace.v1'].spaces[0].pinned[0];
  model.open = false;
  model.children[1].title = model.children[1].url;
  // The live tab should outrank the first saved entry in the preview only.
  initial.tabs.find(tab => tab.id === 2).lastAccessed = 1000;
  model.children.reverse();
  for (let i = 0; i < extra; ++i) {
    model.children.push({ kind: 'entry', id: 'page-' + i, title: 'Review ' + i, url: 'https://example.com/page/' + i });
  }
  edit?.(model);
  const page = await (await suite.browser()).newPage({ viewport: { width, height: 650 } });
  page.setDefaultTimeout(3500);
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  const folder = page.locator('.folder').first();
  await folder.waitFor();
  return { page, folder, row: folder.locator('.folder-row'), search: page.locator('.folder-search input'), options: page.locator('#folder-results [role=option]') };
}

test('hover waits, cancels on exit and opens an existing tab without expanding', { skip }, async t => {
  const { page, folder, row, search, options } = await sidebar(t);
  await row.hover();
  assert.equal(await search.count(), 0);
  await page.mouse.move(1, 1);
  await page.waitForTimeout(480);
  assert.equal(await search.count(), 0);
  await row.hover();
  await search.waitFor();
  assert.equal(await search.evaluate(el => el.matches(':focus')), false);
  assert.match(await options.first().textContent(), /Sidebar explorations/);
  await options.first().click();
  await page.waitForFunction(() => fx.tabs.some(tab => tab.id === 2 && tab.active));
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  assert.equal(await search.count(), 0);
});

test('keyboard selection reveals the path and search opens a saved entry', { skip }, async t => {
  const { page, folder, search, options } = await sidebar(t);
  await folder.press('/');
  await search.press('ArrowDown');
  assert.equal(await options.last().getAttribute('aria-selected'), 'true');
  assert.equal(await options.last().locator('span').innerText(), '/spec');
  assert.equal(await options.last().evaluate(el => el.firstChild.textContent), 'docs.breezer.dev');
  await search.press('ArrowUp');
  await search.press('Escape');
  assert.ok(await folder.evaluate(el => el.matches(':focus')));
  await folder.press('F4');
  await search.fill('missing');
  assert.equal(await options.count(), 0);
  await search.fill('BREEZER.DEV');
  assert.equal(await options.count(), 1);
  await captureScreenshot(page, { path: evidenceDir() + '/folder-preview.png' });
  await search.press('Enter');
  await page.waitForFunction(() => fx.tabs.some(tab => tab.url === 'https://docs.breezer.dev/spec' && tab.active));
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
});

test('large folders bound the result DOM and allow paging and search beyond the first page', { skip }, async t => {
  const { folder, search, options, page } = await sidebar(t, 500);
  await folder.press('/');
  assert.equal(await options.count(), 24);
  await page.getByText('More tabs', { exact: true }).click();
  assert.equal(await options.first().getAttribute('aria-posinset'), '25');
  await search.press('ArrowUp');
  assert.equal(await options.last().getAttribute('aria-selected'), 'true');
  await search.fill('/page/499');
  assert.equal(await options.count(), 1);
  assert.match(await options.first().textContent(), /Review 499/);
});

test('hover hands off to arrow keys and the preview preference survives reload', { skip }, async t => {
  const { page, folder, row, search, options } = await sidebar(t);
  await row.hover();
  await search.waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await options.last().getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Disable folder previews' }).click();
  await page.reload();
  await page.mouse.move(1, 1);
  await row.hover();
  await page.waitForTimeout(500);
  assert.equal(await search.count(), 0);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Search folder' }).click();
  await search.waitFor();
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await search.press('ArrowDown');
  await search.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: 'Close tab', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  assert.ok(await folder.evaluate(el => el.matches(':focus')));
  assert.equal(await search.count(), 0);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Enable folder previews' }).click();
  await page.mouse.move(1, 1);
  await row.hover();
  await search.waitFor();
});

test('right-click targets the pointed pin without opening it or expanding its folder', { skip }, async t => {
  const { page, folder, search, options } = await sidebar(t);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async url => { window.copied = url; } },
  }));
  await folder.press('/');
  await options.last().locator('small').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await menu.getByText('Copy link', { exact: true }).click();
  assert.equal(await page.evaluate(() => window.copied), 'https://docs.breezer.dev/spec');
  assert.ok(await folder.evaluate(el => el.matches(':focus')));
  await folder.press('/');
  await search.fill('/spec');
  await options.first().click({ button: 'right' });
  await menu.getByText('Remove from Design review', { exact: true }).click();
  await page.waitForFunction(() => fx.local['workspace.v1'].spaces[0].pinned.some(pin => pin.id === 'e-spec'));
  assert.equal(await page.evaluate(() => fx.tabs.some(tab => tab.url.endsWith('/spec'))), false);
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
});

test('preview Rename ignores a pin removed while its menu is open', { skip }, async t => {
  const { page, folder, search } = await sidebar(t);
  await folder.press('/');
  await search.fill('/spec');
  await search.press('Shift+F10');
  const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
  await rename.waitFor();
  await page.evaluate(() => {
    const store = fx.local['workspace.v1'];
    const folder = store.spaces[0].pinned[0];
    folder.children = folder.children.filter(entry => entry.id !== 'e-spec');
    store.rev++;
    return chrome.storage.local.set({ 'workspace.v1': store });
  });
  await page.waitForFunction(() => document.querySelector('.folder .count').textContent === '1');
  await rename.click();
  assert.equal(await page.getByRole('textbox', { name: 'Name', exact: true }).count(), 0);
});

for (const width of [235, 145]) {
  test(`keyboard actions rename and unpin a filtered result at ${width}px`, { skip }, async t => {
    const { page, folder, search } = await sidebar(t, 50, width);
    await folder.press('/');
    await search.fill('missing');
    await search.press('Shift+F10');
    assert.equal(await page.getByRole('menu').count(), 0);
    await search.fill('/page/49');
    await search.press('Shift+F10');
    const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
    await rename.waitFor();
    assert.ok(await rename.evaluate(el => el.matches(':focus')));
    await page.keyboard.press('Enter');
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    assert.equal(await name.inputValue(), 'Review 49');
    await name.fill('Final draft');
    // Reopen before the next animation frame. The preview takes a snapshot
    // of the folder contents as soon as F4 is pressed.
    await folder.evaluate(node => node.addEventListener('focus', () => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true }));
    }, { once: true }));
    await name.press('Enter');
    await search.fill('Final draft');
    assert.equal(await page.locator('#folder-results [role=option]').count(), 1);
    await search.press('ContextMenu');
    await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
    await page.waitForFunction(() => fx.local['workspace.v1'].spaces[0].pinned[0].children.length === 51);
    assert.equal(await page.evaluate(() => fx.local['workspace.v1'].spaces[0].pinned[0].children.some(pin => pin.id === 'page-49')), false);
    assert.equal(await page.evaluate(() => fx.tabs.some(tab => tab.url.endsWith('/page/49'))), false);
    assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  });
}

test('a moving pointer postpones the preview until it rests, and leaving cancels it', { skip }, async t => {
  const { page, row, search } = await sidebar(t);
  const box = await row.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 10, y);
  // Keep drifting beyond the jitter radius for longer than the 400 ms dwell.
  for (let step = 1; step <= 8; ++step) {
    await page.waitForTimeout(100);
    await page.mouse.move(box.x + 10 + step * 8, y);
  }
  assert.equal(await search.count(), 0);
  // Sub-pixel tremor still counts as resting.
  await page.mouse.move(box.x + 75, y + 1);
  await search.waitFor({ timeout: 900 });
  await page.mouse.move(1, 1);
  await search.waitFor({ state: 'detached' });
  await page.mouse.move(box.x + 10, y);
  await page.waitForTimeout(150);
  await page.mouse.move(1, 1);
  await page.waitForTimeout(500);
  assert.equal(await search.count(), 0);
});

test('the delay choice persists, and disabled previews fall back to a plain tooltip', { skip }, async t => {
  const { page, row, search } = await sidebar(t);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Preview delay' }).click();
  assert.equal(await page.getByRole('menuitemradio', { name: 'Standard (400 ms)' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemradio', { name: 'Long (800 ms)' }).click();
  await page.reload();
  await page.mouse.move(1, 1);
  await row.hover();
  await page.waitForTimeout(550);
  assert.equal(await search.count(), 0);
  await search.waitFor({ timeout: 900 });
  assert.equal(await row.getAttribute('title'), null, 'a rich preview needs no native tooltip');
  await page.keyboard.press('Escape');
  await page.mouse.move(1, 1);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Disable folder previews' }).click();
  await row.click({ button: 'right' });
  assert.equal(await page.getByRole('menuitem', { name: 'Preview delay' }).count(), 0);
  await page.keyboard.press('Escape');
  await page.mouse.move(1, 1);
  await row.hover();
  assert.equal(await row.getAttribute('title'), 'Design review\n2 tabs');
  await page.waitForTimeout(900);
  assert.equal(await search.count(), 0);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Enable folder previews' }).click();
  await page.mouse.move(1, 1);
  await row.hover();
  assert.equal(await row.getAttribute('title'), null);
  await search.waitFor({ timeout: 1200 });
});

test('a long path is clipped after the whole host and appears only for the chosen result', { skip }, async t => {
  const path = '/' + 'nested-section/'.repeat(12) + 'final';
  const { page, folder, search, options } = await sidebar(t, 0, 235, model => {
    model.children.push({ kind: 'entry', id: 'deep', title: 'Deep page', url: 'https://docs.breezer.dev' + path });
  });
  await folder.press('/');
  await search.fill('Deep page');
  const option = options.first();
  const measure = () => option.locator('small').evaluate(small => {
    const host = document.createRange();
    host.selectNodeContents(small.firstChild);
    const span = small.querySelector('span');
    const box = small.getBoundingClientRect();
    const text = host.getBoundingClientRect();
    return {
      host: small.firstChild.textContent, hostWhole: text.right <= box.right + 0.5,
      path: span.textContent, visible: getComputedStyle(span).visibility,
      clipped: span.scrollWidth > span.clientWidth, ellipsis: getComputedStyle(span).textOverflow,
    };
  });
  const chosen = await measure();
  assert.deepEqual(chosen, { host: 'docs.breezer.dev', hostWhole: true, path, visible: 'visible', clipped: true, ellipsis: 'ellipsis' });
  assert.equal(await option.getAttribute('title'), 'Deep page\ndocs.breezer.dev' + path);
  await search.fill('docs.breezer.dev');
  await page.mouse.move(1, 1);
  const other = options.filter({ hasText: 'Deep page' });
  assert.notEqual(await other.getAttribute('aria-selected'), 'true');
  assert.equal(await other.locator('span').evaluate(span => getComputedStyle(span).visibility), 'hidden');
});
