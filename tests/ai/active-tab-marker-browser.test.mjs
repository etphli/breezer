import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

async function sidebar(width = 240) {
  const page = await (await suite.browser()).newPage({
    viewport: { width, height: 420 }, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  const data = seed();
  data.local['workspace.v1'].spaces[0].pinned[0].open = false;
  for (let id = 10; id <= 50; id++) {
    const url = `https://example.com/${id}`;
    data.tabs.push({ ...data.tabs[3], id, url, title: `Tab ${id}`, index: data.tabs.length });
    data.local['workspace.members.v1'].tabs[id] = { s: 'space-work', u: url, k: 'S1' };
  }
  await page.addInitScript(installFixture, { seed: data, bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('#today .row.active').waitFor();
  const pane = page.locator('#space-pane');
  const marker = page.locator('.active-tab-marker');
  const activate = id => page.evaluate(id => chrome.tabs.update(id, { active: true }), id);
  const edge = direction => page.getByRole('button', { name: `Jump to active tab ${direction}` }).waitFor();
  return { page, pane, marker, activate, edge, errors };
}

test('fast activation, large scroll jumps and keyboard reveal track the active row', { skip }, async () => {
  const { page, pane, marker, activate, edge, errors } = await sidebar();
  const geometry = () => pane.evaluate(el => [el.clientHeight, el.scrollHeight, el.clientWidth]);
  const before = await geometry();
  await activate(30);
  await edge('below');
  assert.deepEqual(await geometry(), before);
  const bounds = await pane.boundingBox();
  const bottom = await marker.boundingBox();
  assert.equal(bottom.y + bottom.height, bounds.y + bounds.height - 4);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await edge('above');
  assert.equal((await marker.boundingBox()).y, bounds.y + 4);
  await marker.press('Enter');
  await marker.waitFor({ state: 'hidden' });
  await page.locator('#today .row.active:focus').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 't:30');
  assert.deepEqual(errors, []);
});

test('compact marker clears drag targets and reveals a closed folder without expanding it', { skip }, async () => {
  const { page, pane, marker, activate, edge, errors } = await sidebar(88);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await activate(2);
  await page.locator('.folder-row.contains-active').waitFor();
  await edge('above');
  const box = await marker.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 88);
  const container = page.locator('#sidebar');
  await container.evaluate(el => el.classList.add('dragging'));
  assert.equal(await marker.isVisible(), false);
  await container.evaluate(el => el.classList.remove('dragging'));
  await marker.click();
  await page.locator('.folder[aria-expanded="false"]:focus').waitFor();
  await marker.waitFor({ state: 'hidden' });
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await edge('above');
  await activate(8);
  await page.locator('#favorites .tile.active').waitFor();
  await marker.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

test('resizing the pane and revealing a pin preserve the active selection', { skip }, async () => {
  const { page, pane, marker, activate, edge, errors } = await sidebar();
  await activate(15);
  await edge('below');
  await page.setViewportSize({ width: 240, height: 960 });
  await marker.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 240, height: 420 });
  await edge('below');
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await activate(1);
  await page.locator('#pinned .row.active').waitFor();
  await edge('above');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await marker.press('Space');
  await marker.waitFor({ state: 'hidden' });
  await page.locator('#pinned .row.active:focus').waitFor();
  assert.equal(await page.evaluate(() => fx.tabs.find(tab => tab.active).id), 1);
  assert.deepEqual(errors, []);
});
