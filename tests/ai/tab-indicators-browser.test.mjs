import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(t) {
  const initial = seed();
  Object.assign(initial.tabs.find(tab => tab.id === 8), { title: '(106) Calendar', audible: true });
  initial.tabs.find(tab => tab.id === 3).url = 'http://localhost:8080/a';
  initial.tabs.find(tab => tab.id === 4).url = 'http://localhost:8081/b';
  const page = await (await suite.browser()).newPage({ viewport: { width: 260, height: 760 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(3500);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('.folder').first().waitFor();
  return page;
}

async function appearance(page, name) {
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  await page.getByRole('menuitem', { name: 'Tab appearance…' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

test('hidden Organize button remains accessible from the active space menu', { skip }, async t => {
  const page = await sidebar(t);
  const organize = page.getByRole('button', { name: 'Organize tabs' });
  await appearance(page, 'Hide Organize button');
  await organize.waitFor({ state: 'hidden' });
  await page.reload();
  const space = page.locator('#spaces [aria-selected=true]');
  await space.focus();
  assert.equal(await organize.isVisible(), false);
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Organize tabs…' }).click();
  await page.getByRole('menuitem', { name: 'Tab appearance…' }).click();
  await page.getByRole('menuitem', { name: 'Show Organize button' }).click();
  await organize.waitFor();
});

test('tile status is opt-in and independent of title and favicon visibility', { skip }, async t => {
  const page = await sidebar(t);
  const tile = page.locator('[data-key="v:v-cal"]');
  const favicon = page.locator('[data-key="e:e-linear"] > .favicon');
  assert.equal(await tile.getAttribute('data-badge'), null);
  await appearance(page, 'Show unread counts');
  await page.locator('[data-badge="99+"]').waitFor();
  await appearance(page, 'Show media status');
  await page.locator('[aria-description="playing audio, 106 unread"]').waitFor();
  await page.evaluate(() => chrome.tabs.update(8, { muted: true }));
  await page.locator('[data-muted][aria-description="muted, 106 unread"]').waitFor();
  await page.evaluate(() => chrome.storage.session.set({ 'breezer.media.pip': { 8: 'doc' } }));
  await page.locator('[aria-description="muted, picture-in-picture, 106 unread"]').waitFor();
  await page.reload();
  await page.locator('[data-badge="♫ ▣ 99+"]').waitFor();
  await page.evaluate(() => chrome.storage.session.remove('breezer.media.pip'));
  await page.locator('[aria-description="muted, 106 unread"]').waitFor();
  await appearance(page, 'Hide titles');
  await appearance(page, 'Hide favicons');
  assert.equal(await tile.locator('.tile-label').isVisible(), false);
  assert.equal(await tile.locator('.favicon').isVisible(), true);
  assert.equal(await favicon.isVisible(), false);
  await appearance(page, 'Hide unread counts');
  await appearance(page, 'Hide media status');
  await page.locator('[data-badge]').waitFor({ state: 'detached' });
  assert.equal(await tile.getAttribute('aria-description'), null);
  assert.equal(await tile.getAttribute('data-muted'), null);
  await appearance(page, 'Strike out sleeping tabs');
  const sleeper = page.locator('[data-key="e:e-spec"] .title');
  assert.equal(await sleeper.evaluate(node => getComputedStyle(node).textDecorationLine), 'line-through');
  await page.setViewportSize({ width: 125, height: 760 });
  assert.equal(await favicon.isVisible(), true, 'compact rail must retain an identity');
});

test('local stripes persist by origin, and folder glyph opens with its folder', { skip }, async t => {
  const page = await sidebar(t);
  const first = page.locator('[data-key="t:3"]');
  const stripe = node => getComputedStyle(node, '::before').backgroundImage;
  assert.match(await first.evaluate(stripe), /repeating-linear-gradient/);
  await first.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide stripes for localhost:8080' }).click();
  await page.locator('[data-key="t:3"][data-local]').waitFor({ state: 'detached' });
  await page.reload();
  assert.equal(await first.evaluate(stripe), 'none');
  assert.match(await page.locator('[data-key="t:4"]').evaluate(stripe), /repeating-linear-gradient/);
  await first.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show stripes for localhost:8080' }).click();
  await page.locator('[data-key="t:3"][data-local]').waitFor();
  const glyph = page.locator('.folder-glyph path').first();
  const path = node => getComputedStyle(node).d;
  const open = await glyph.evaluate(path);
  await page.locator('.folder-row').first().click();
  await page.locator('.folder[aria-expanded="false"]').waitFor();
  assert.notEqual(await glyph.evaluate(path), open);
});

test('domain tooltips preserve sidebar labels and controls across reload and opt-out', { skip }, async t => {
  const page = await sidebar(t);
  const row = page.locator('[data-key="t:3"]');
  const tile = page.locator('[data-key="v:v-cal"]');
  const title = await row.locator('.title').textContent();
  assert.equal(await row.getAttribute('title'), title);
  assert.equal(await tile.getAttribute('title'), 'Calendar');
  await appearance(page, 'Show domains on hover');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await row.locator('.title').hover();
    assert.equal(await row.getAttribute('title'), title + '\nlocalhost');
    assert.equal(await row.locator('.row-action').getAttribute('title'), 'Close tab');
    assert.equal(await row.getAttribute('aria-label'), title);
    await tile.hover();
    assert.equal(await tile.getAttribute('title'), 'Calendar\ncalendar.example.com');
  }
  await appearance(page, 'Hide domains on hover');
  await page.locator('[data-key="v:v-cal"][title="Calendar"]').waitFor();
  assert.equal(await row.getAttribute('title'), title);
  assert.equal(await tile.getAttribute('title'), 'Calendar');
});
