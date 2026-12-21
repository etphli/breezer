import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function setup(t, shortcuts = false) {
  const initial = seed();
  initial.tabs[0].lastAccessed = 100;
  initial.tabs[3].splitViewId = initial.tabs[4].splitViewId = 0;
  initial.tabs[4].lastAccessed = 200;
  const page = await (await suite.browser()).newPage({ viewport: { width: 224, height: 550 } });
  page.setDefaultTimeout(3000);
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('.folder').first().waitFor();
  await page.evaluate(async shortcuts => {
    const { installTabSwitcher } = await import('./tab-switcher.js');
    const state = { get tabs() { return new Map(fx.tabs.map(tab => [tab.id, tab])); } };
    if (shortcuts) chrome.commands = { getAll: async () => fx.commands || [] };
    window.cycle = installTabSwitcher({
      shortcuts, visitRank: id => fx.visits?.[id] || 0,
      sidebar: document.querySelector('#sidebar'), state,
      activate: id => chrome.tabs.update(id, { active: true }),
      closeTabs: ids => chrome.tabs.remove(ids),
    });
  }, shortcuts);
  const dialog = page.getByRole('dialog', { name: 'Switch tabs' });
  const options = dialog.getByRole('listbox').getByRole('option');
  const selected = dialog.getByRole('listbox').getByRole('option', { selected: true });
  return { page, dialog, options, selected };
}

test('cycle, reverse and cancel leave the active tab intact until commit', { skip }, async t => {
  const { page, dialog, options, selected } = await setup(t);
  await page.locator('#new-tab').focus();
  await page.evaluate(() => cycle());
  assert.equal(await options.count(), 7);
  assert.match(await selected.innerText(), /Arc review notes.*Mail/s);
  await page.evaluate(() => cycle());
  assert.match(await selected.innerText(), /Inbox/);
  await page.evaluate(() => cycle(-1));
  await page.keyboard.press('Escape');
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.evaluate(() => fx.tabs.find(tab => tab.active).id), 3);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'new-tab');
  await page.evaluate(() => cycle(-1));
  assert.match(await selected.innerText(), /Calendar/);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => fx.tabs.find(tab => tab.active).id === 5);
});

test('cards preserve selection across order changes and close a split together', { skip }, async t => {
  const { page, dialog, options, selected } = await setup(t);
  await page.evaluate(() => cycle());
  await dialog.getByLabel('Tab layout').selectOption('cards');
  await dialog.getByLabel('Tab order').selectOption('position');
  assert.match(await options.first().innerText(), /Inbox/);
  await selected.getByText('docs.breezer.dev').waitFor();
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await captureScreenshot(page, { path: evidenceDir() + '/tab-switcher.png' });
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => document.querySelectorAll('#tab-switcher [role=option]').length === 6);
  assert.deepEqual(await page.evaluate(() => fx.calls.find(([name]) => name === 'tabs.remove')[1]), [4, 5]);
  assert.match(await selected.innerText(), /Miso/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => cycle());
  assert.equal(await dialog.getByLabel('Tab layout').inputValue(), 'cards');
  await options.first().click();
  await page.waitForFunction(() => fx.tabs.find(tab => tab.active).id === 1);
});

const activations = page => page.evaluate(() =>
  fx.calls.filter(([name, , props]) => name === 'tabs.update' && props.active).map(([, id]) => id));

test('tap uses live visits without opening a dialog, reverse respects position', { skip }, async t => {
  const { page, dialog } = await setup(t, true);
  await page.evaluate(() => { fx.visits = { 6: 1 }; });
  await page.locator('#new-tab').focus();
  await page.keyboard.press('Alt+Shift+j');
  assert.deepEqual(await activations(page), [6]);
  assert.equal(await dialog.isVisible(), false);
  await page.evaluate(() => cycle());
  await dialog.getByLabel('Tab order').selectOption('position');
  await page.keyboard.press('Escape');
  await page.locator('#new-tab').focus();
  await page.keyboard.press('Alt+Shift+k');
  assert.deepEqual(await activations(page), [6, 5]);
});

test('hold previews a split, ignores auto-repeat, cycles and commits once on release', { skip }, async t => {
  const { page, dialog, selected } = await setup(t, true);
  await page.locator('#new-tab').focus();
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.down('j');
  await dialog.waitFor();
  await captureScreenshot(page, { path: evidenceDir() + '/tab-switcher-hold.png' });
  await page.keyboard.down('j');
  await page.keyboard.up('j');
  assert.match(await selected.innerText(), /Arc review notes.*Mail/s);
  await page.keyboard.press('j');
  assert.match(await selected.innerText(), /Inbox/);
  await page.keyboard.press('k');
  assert.match(await selected.innerText(), /Arc review notes.*Mail/s);
  assert.deepEqual(await activations(page), []);
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  assert.deepEqual(await activations(page), [5]);
  assert.equal(await dialog.isVisible(), false);
});

test('escape and blur abandon the gesture, direct mode still allows the menu', { skip }, async t => {
  const { page, dialog } = await setup(t, true);
  for (const cancel of ['Escape', 'blur']) {
    await page.locator('#new-tab').focus();
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.keyboard.press('j');
    await dialog.waitFor();
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
    assert.equal(await dialog.isVisible(), false);
    assert.deepEqual(await activations(page), []);
  }
  await page.evaluate(() => cycle());
  await dialog.getByLabel('Tab layout').selectOption('direct');
  await page.keyboard.press('Escape');
  await page.locator('#new-tab').focus();
  await page.keyboard.press('Alt+Shift+j', { delay: 250 });
  assert.equal(await dialog.isVisible(), false);
  assert.deepEqual(await activations(page), [5]);
  await page.evaluate(() => cycle());
  await dialog.waitFor();
});

test('assigned commands and text editing bypass the local binder', { skip }, async t => {
  const { page, dialog } = await setup(t, true);
  await page.evaluate(() => {
    fx.commands = [{ name: 'switch-tabs', shortcut: 'Alt+Shift+J' }];
    window.dispatchEvent(new Event('focus'));
  });
  await page.locator('#new-tab').focus();
  await page.keyboard.press('Alt+Shift+j');
  await page.evaluate(() => {
    const input = document.createElement('input');
    document.querySelector('#sidebar').append(input);
    input.focus();
  });
  await page.keyboard.press('Alt+Shift+k');
  assert.deepEqual(await activations(page), []);
  await page.evaluate(() => cycle(1, true));
  await dialog.waitFor();
  await page.keyboard.press('Enter');
  assert.deepEqual(await activations(page), [5]);
});
