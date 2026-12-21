import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(t, extra = 0, width = 235) {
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
    await name.press('Enter');
    await page.waitForFunction(() => document.activeElement.matches('.folder'));
    await folder.press('F4');
    await search.fill('Final draft');
    await search.press('ContextMenu');
    await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
    await page.waitForFunction(() => fx.local['workspace.v1'].spaces[0].pinned[0].children.length === 51);
    assert.equal(await page.evaluate(() => fx.local['workspace.v1'].spaces[0].pinned[0].children.some(pin => pin.id === 'page-49')), false);
    assert.equal(await page.evaluate(() => fx.tabs.some(tab => tab.url.endsWith('/page/49'))), false);
    assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  });
}
