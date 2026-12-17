import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
const manifest = {
  id: 'work', name: 'Work', version: '1',
  actions: [{ label: 'Docs', url: 'https://example.org:8443/docs?q=one#start' }],
};

async function sidebar() {
  const page = await (await suite.browser()).newPage({ viewport: { width: 260, height: 800 } });
  page.setDefaultTimeout(4500);
  const errors = collectErrors(page);
  const base = await suite.base();
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.goto(base + '/sidebar-plugins.html');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose JSON file' }).click();
  await (await chooser).setFiles({
    name: 'work.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(manifest)),
  });
  await page.getByRole('button', { name: 'Approve and enable' }).click();
  await page.getByText('Enabled', { exact: true }).waitFor();

  const requests = [];
  page.on('request', request => {
    if (request.url() === base + '/sidebar-plugins.js') requests.push(request.url());
  });
  await page.goto(base + '/workspace.html#/sidebar?w=7');
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const link = item('Link · Work · Docs');
  const manage = item('Manage sidebar plugins…');
  const open = async () => {
    await page.getByRole('button', { name: 'Organize tabs' }).click();
    await item('Plugin links…').click();
    await manage.waitFor();
  };
  const created = () => page.evaluate(() => fx.calls.filter(([op]) => op === 'tabs.create').map(([, tab]) => tab.url));
  return { page, errors, requests, item, link, manage, open, created, base };
}

test('Organize loads plugins on demand and opens the approved URL in the workspace', { skip }, async () => {
  const { page, errors, requests, item, link, created } = await sidebar();
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  await item('Plugin links…').waitFor();
  assert.equal(requests.length, 0);
  await item('Plugin links…').click();
  await link.waitFor();
  assert.equal(requests.length, 1);
  assert.deepEqual(await created(), []);
  await link.click();
  await page.waitForFunction(url => fx.tabs.some(tab => tab.active && tab.windowId === 7 && tab.url === url), manifest.actions[0].url);
  assert.deepEqual(await created(), [manifest.actions[0].url]);
  assert.deepEqual(errors, []);
});

for (const change of ['disable', 'replace']) {
  test(`an open workspace link cannot use stale consent after ${change}`, { skip }, async () => {
    const { page, errors, link, manage, open, created, base } = await sidebar();
    await open();
    await link.waitFor();
    await page.evaluate(async change => {
      const { changePlugin, readPlugins } = await import('/sidebar-plugins.js');
      const [saved] = await readPlugins(chrome);
      if (change === 'disable') await changePlugin(chrome, saved, 'disable');
      else await changePlugin(chrome, saved, 'approve', {
        ...saved.current, version: '2', actions: [{ label: 'Docs', url: 'https://example.net/new' }],
      });
    }, change);
    await link.click();
    await page.getByText('Plugin changed or disabled. Reopen Organize tabs.').waitFor();
    assert.deepEqual(await created(), []);
    await open();
    if (change === 'disable') {
      assert.equal(await link.count(), 0);
      await manage.click();
    } else {
      await link.click();
    }
    const expected = change === 'disable' ? base + '/sidebar-plugins.html' : 'https://example.net/new';
    await page.waitForFunction(url => fx.tabs.some(tab => tab.url === url), expected);
    assert.deepEqual(await created(), [expected]);
    assert.deepEqual(errors, []);
  });
}

test('the workspace hides a modified destination with an outdated approval', { skip }, async () => {
  const { page, errors, link, open, created } = await sidebar();
  await open();
  await link.waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    const { pluginKey } = await import('/sidebar-plugins.js');
    const records = (await chrome.storage.local.get(pluginKey))[pluginKey];
    records[0].current.actions[0].url = 'https://example.net/unreviewed';
    await chrome.storage.local.set({ [pluginKey]: records });
  });
  await open();
  assert.equal(await link.count(), 0);
  assert.deepEqual(await created(), []);
  assert.deepEqual(errors, []);
});
