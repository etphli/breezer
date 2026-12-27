import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(t, local = true) {
  const initial = seed();
  Object.assign(initial.tabs.find(tab => tab.id === 8), { title: '(106) Calendar', audible: true });
  if (local) initial.tabs.find(tab => tab.id === 3).url = 'http://localhost:8080/a';
  if (local) initial.tabs.find(tab => tab.id === 4).url = 'http://localhost:8081/b';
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

test('rows show unread and picture-in-picture status beside, not instead of, their controls', { skip }, async t => {
  const page = await sidebar(t);
  const mail = page.locator('[data-key="t:5"]');
  assert.equal(await mail.getAttribute('data-badge'), null);
  await appearance(page, 'Show unread counts');
  await page.locator('[data-key="t:5"][data-badge="3"][aria-description="3 unread"]').waitFor();
  const pill = () => mail.evaluate(row => {
    const style = getComputedStyle(row, '::after');
    return { content: style.content, order: style.order, action: getComputedStyle(row.querySelector('.row-action')).order };
  });
  assert.deepEqual(await pill(), { content: '"3"', order: '1', action: '2' });
  await appearance(page, 'Show media status');
  await page.evaluate(() => chrome.storage.session.set({ 'breezer.media.pip': { 5: 'doc' } }));
  await page.locator('[data-key="t:5"][data-badge="▣ 3"][aria-description="picture-in-picture, 3 unread"]').waitFor();
  await page.evaluate(() => {
    const tab = fx.tabs.find(tab => tab.id === 5);
    tab.title = '(12) Mail';
    fx.fire('tabs.onUpdated', 5, { title: tab.title }, tab);
  });
  await page.locator('[data-key="t:5"][data-badge="▣ 12"]').waitFor();
  // Rows keep their own mute button, so audio adds no duplicate pill.
  assert.equal(await page.locator('[data-key="e:e-linear"]').getAttribute('data-badge'), null);
  await page.evaluate(() => {
    const tab = fx.tabs.find(tab => tab.id === 5);
    tab.discarded = true;
    fx.fire('tabs.onUpdated', 5, { discarded: true }, tab);
  });
  await page.locator('[data-key="t:5"][data-badge]').waitFor({ state: 'detached' });
  assert.equal(await mail.getAttribute('aria-description'), null);
  assert.equal(await mail.evaluate(row => row.style.getPropertyValue('--tab-badge')), '');
});

test('compact rows keep status in the accessible description without a pill', { skip }, async t => {
  const page = await sidebar(t);
  await appearance(page, 'Show unread counts');
  const mail = page.locator('[data-key="t:5"]');
  await page.locator('[data-key="t:5"][data-badge="3"]').waitFor();
  await page.setViewportSize({ width: 125, height: 760 });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-key="t:5"]'), '::after').content !== '"3"');
  assert.equal(await mail.getAttribute('aria-description'), '3 unread');
});

// Composites each translucent layer over the sidebar so the ratio reflects what is drawn.
function contrast([selector, pseudo]) {
  const node = document.querySelector(selector);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let at = node; at; at = at.parentElement) layers.unshift(getComputedStyle(at).backgroundColor);
  layers.push(getComputedStyle(node, pseudo).backgroundColor);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 1, 1);
  for (const color of layers) { context.fillStyle = color; context.fillRect(0, 0, 1, 1); }
  const back = [...context.getImageData(0, 0, 1, 1).data];
  context.fillStyle = getComputedStyle(node, pseudo).color;
  context.fillRect(0, 0, 1, 1);
  const fore = [...context.getImageData(0, 0, 1, 1).data];
  const luminance = rgb => {
    const [r, g, b] = rgb.slice(0, 3).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [luminance(fore), luminance(back)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

test('tile and row status text meets contrast in light and dark schemes', { skip }, async t => {
  const page = await sidebar(t);
  await appearance(page, 'Show unread counts');
  await page.locator('[data-key="t:5"][data-badge]').waitFor();
  await page.locator('[data-key="v:v-cal"][data-badge]').waitFor();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(scheme => document.documentElement.dataset.scheme === scheme, colorScheme);
    for (const selector of ['[data-key="t:5"]', '[data-key="v:v-cal"]']) {
      const ratio = await page.evaluate(contrast, [selector, '::after']);
      assert.ok(ratio >= 4.5, `${selector} ${colorScheme} contrast ${ratio.toFixed(2)}`);
    }
  }
});

test('pressing a tile gives feedback that scales only when motion is allowed', { skip }, async t => {
  const page = await sidebar(t);
  const tile = page.locator('[data-key="v:v-chat"]');
  const pressed = async () => {
    const box = await tile.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Let the 120 ms press transition settle when motion is allowed.
    await page.waitForTimeout(200);
    const style = await tile.evaluate(node => ({ transform: getComputedStyle(node).transform, active: node.matches(':active') }));
    await page.mouse.up();
    return style;
  };
  const reduced = await pressed();
  assert.equal(reduced.active, true);
  assert.equal(reduced.transform, 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const full = await pressed();
  assert.match(full.transform, /^matrix\(0\.97/);
});

test('double-click reload leaves rename on the menu and on pinned rows', { skip }, async t => {
  const page = await sidebar(t);
  await page.evaluate(() => { chrome.tabs.reload = async id => fx.calls.push(['reload', id]); });
  await appearance(page, 'Double-click to reload home');
  const tile = page.locator('#favorites [data-key="v:v-cal"]');
  await tile.dblclick();
  await page.waitForFunction(() => fx.calls.some(([name, id]) => name === 'reload' && id === 8));
  assert.equal(await page.getByRole('textbox', { name: 'Name', exact: true }).count(), 0);
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await name.waitFor();
  await name.press('Escape');
  await page.locator('[data-key="e:e-linear"] .title').dblclick();
  await name.waitFor();
  await name.press('Escape');
  await appearance(page, 'Double-click to rename');
  await tile.dblclick();
  await name.waitFor();
  assert.equal(await page.evaluate(() => fx.calls.filter(([name]) => name === 'reload').length), 1);
});

test('split markers follow both panes, multiple splits, favorites and exit', { skip }, async t => {
  const page = await sidebar(t, false);
  const mark = page.locator('[data-split]');
  const setSplit = (ids, splitViewId) => page.evaluate(({ ids, splitViewId }) => {
    for (const tab of fx.tabs.filter(tab => ids.includes(tab.id))) {
      tab.splitViewId = splitViewId;
      fx.fire('tabs.onUpdated', tab.id, { splitViewId }, tab);
    }
  }, { ids, splitViewId });
  const first = page.locator('[data-key="t:3"]');
  const second = page.locator('[data-key="t:4"]');
  const favorite = page.locator('[data-key="v:v-cal"]');
  const pin = page.locator('[data-key="e:e-linear"]');
  assert.equal(await mark.count(), 0);
  await setSplit([3, 4], 0);
  await mark.nth(1).waitFor();
  for (const row of [first, second]) {
    assert.match(await row.getAttribute('aria-label'), /, Split View$/);
    assert.match(await row.getAttribute('title'), /Split View$/);
    assert.equal(await row.locator('.split-marker').isVisible(), false);
  }
  assert.equal(await mark.count(), 2);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('[data-scheme="dark"]').first().waitFor();
  await captureScreenshot(page, { path: evidenceDir() + '/breezer-split-sidebar.png' });
  await setSplit([1, 8], 42);
  await mark.nth(3).waitFor();
  const checkPair = async () => {
    const left = await first.boundingBox();
    const right = await second.boundingBox();
    assert.equal(left.y, right.y);
    assert.equal(left.x + left.width, right.x);
    assert.ok(Math.abs(left.width - right.width) <= 1);
  };
  await checkPair();
  assert.ok(await pin.locator('.split-marker').isVisible());
  await second.click();
  await page.waitForFunction(() => fx.tabs.find(tab => tab.id === 4).active);
  await checkPair();
  await page.setViewportSize({ width: 118, height: 760 });
  assert.ok(await favorite.locator('.split-marker').isVisible());
  await checkPair();
  await captureScreenshot(page, { path: evidenceDir() + '/breezer-split-compact.png' });
  await setSplit([3, 4], -1);
  // The two tab updates can render separately. Wait for both panes to exit.
  await page.locator('[data-key="t:3"][data-split], [data-key="t:4"][data-split]').first().waitFor({ state: 'detached' });
  assert.doesNotMatch(await second.getAttribute('aria-label'), /Split View/);
  assert.ok((await second.boundingBox()).y > (await first.boundingBox()).y);
  await setSplit([1, 8], -1);
  await mark.first().waitFor({ state: 'detached' });
  assert.doesNotMatch(await favorite.getAttribute('title'), /Split View/);
});

test('a split keeps center clicks separate from mute and disambiguates matching icons', { skip }, async t => {
  const page = await sidebar(t, false);
  await page.setViewportSize({ width: 200, height: 720 });
  await page.evaluate(() => {
    const left = fx.tabs.find(tab => tab.id === 3);
    for (const id of [3, 4]) {
      const tab = fx.tabs.find(item => item.id === id);
      const change = { splitViewId: 5, favIconUrl: left.favIconUrl,
        title: id === 3 ? 'GitHub Inbox' : 'GitHub Work', audible: id === 4 };
      Object.assign(tab, change);
      fx.fire('tabs.onUpdated', id, change, tab);
    }
  });
  const pane = page.locator('[data-pane="second"]');
  await pane.click();
  assert.equal(await page.evaluate(() => fx.tabs.find(tab => tab.active).id), 4);
  await pane.getByRole('button', { name: 'Mute tab' }).click();
  await pane.getByRole('button', { name: 'Unmute tab' }).waitFor();
  for (const width of [118, 42]) {
    await page.setViewportSize({ width, height: 720 });
    await page.locator('[data-pane][data-compact-label="WO"]').waitFor();
    const panes = await page.locator('[data-pane]').evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node, '::after');
      const image = node.querySelector('.favicon').getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return [node.dataset.compactLabel, style.display !== 'none', !image.width ||
        (image.left >= bounds.left && image.right <= bounds.right)];
    }));
    assert.deepEqual(panes, [['IN', true, true], ['WO', true, true]]);
  }
});
