import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

test('local file review, reload and rollback require approval and preserve the active version on failure', { skip }, async () => {
  const page = await (await suite.browser()).newPage();
  page.setDefaultTimeout(3500);
  const errors = collectErrors(page);
  const base = await suite.base();
  const external = [];
  page.on('request', request => { if (!request.url().startsWith(base + '/')) external.push(request.url()); });
  await page.addInitScript(installFixture, { seed: seed() });
  await page.goto(base + '/sidebar-plugins.html');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const choose = async (value, reload = false) => {
    const chooser = page.waitForEvent('filechooser');
    await click(reload ? 'Reload file' : 'Choose JSON file');
    await (await chooser).setFiles({ name: 'links.json', mimeType: 'application/json',
      buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) });
  };
  const menu = () => page.evaluate(async () => {
    const { getPluginActions } = await import('/sidebar-plugins.js');
    return (await getPluginActions({ api: chrome })).map(entry => entry.label);
  });
  const first = { id: 'work', name: 'Work', version: '1', actions: [{ label: 'News', url: 'https://example.org:8443/latest' }] };
  const next = { ...first, version: '2', actions: [{ label: 'Docs', url: 'https://example.net/' }] };
  await choose(first);
  assert.equal(await page.textContent('dialog dt span'), 'example.org:8443');
  assert.equal(await page.textContent('dialog dd'), first.actions[0].url);
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-plugins.png' });
  assert.deepEqual(await menu(), []);
  await click('Approve and enable');
  await page.getByText('Enabled', { exact: true }).waitFor();
  const original = ['Link · Work · News'];
  for (const bad of ['{', ' '.repeat(16385), { ...next, id: 'other' }, { ...next, script: 'run' }]) {
    await choose(bad, true);
    await page.waitForSelector('[role=status]:not(:empty)');
    assert.deepEqual(await menu(), original);
  }
  await choose(next, true);
  await click('Cancel');
  assert.deepEqual(await menu(), original);
  await choose(next, true);
  await page.evaluate(() => {
    const set = chrome.storage.local.set;
    chrome.storage.local.set = async () => { chrome.storage.local.set = set; throw new Error('Storage full'); };
  });
  await click('Approve and enable');
  await page.getByText('Storage full').waitFor();
  assert.deepEqual(await menu(), original);
  await choose(next, true);
  await click('Approve and enable');
  await page.locator('section dt').filter({ hasText: 'Docs' }).waitFor();
  assert.deepEqual(await menu(), ['Link · Work · Docs']);
  await click('Roll back');
  assert.equal(await page.textContent('dialog dd'), first.actions[0].url);
  await click('Approve and enable');
  await page.locator('section dd').filter({ hasText: 'latest' }).waitFor();
  assert.deepEqual(await menu(), original);
  await click('Disable');
  await page.getByText('Disabled', { exact: true }).waitFor();
  assert.deepEqual(await menu(), []);
  await page.reload();
  await click('Review and enable');
  assert.deepEqual(await menu(), []);
  await click('Approve and enable');
  await page.setViewportSize({ width: 320, height: 700 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  page.once('dialog', prompt => prompt.accept());
  await click('Remove');
  await page.getByText('No plugins saved on this device.').waitFor();
  assert.deepEqual(await menu(), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});

test('a pending review cannot revive a disabled version or overwrite another review', { skip }, async () => {
  const page = await (await suite.browser()).newPage();
  await page.addInitScript(installFixture, { seed: seed() });
  await page.goto(await suite.base() + '/sidebar-plugins.html');
  const result = await page.evaluate(async () => {
    const { changePlugin, readPlugins } = await import('/sidebar-plugins.js');
    const candidate = { id: 'test', name: 'Test', version: '1', actions: [{ label: 'Test', url: 'https://example.org/' }] };
    const [saved] = await changePlugin(chrome, undefined, 'approve', candidate);
    const updates = await Promise.allSettled([
      changePlugin(chrome, saved, 'disable'),
      changePlugin(chrome, saved, 'approve', { ...candidate, version: '2' }),
    ]);
    const [current] = await readPlugins(chrome);
    return [updates.map(update => update.status), current.approval, current.current.version];
  });
  assert.deepEqual(result, [['fulfilled', 'rejected'], null, '1']);
});

test('safe mode suspends existing actions, rejects pending approvals and keeps revoked links disabled', { skip }, async t => {
  const page = await (await suite.browser()).newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.addInitScript(installFixture, { seed: seed() });
  await page.goto(await suite.base() + '/sidebar-plugins.html');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.evaluate(async () => {
    const { changePlugin, getPluginActions } = await import('/sidebar-plugins.js');
    for (const id of ['one', 'two']) {
      await changePlugin(chrome, undefined, 'approve', {
        id, name: id, version: '1', actions: [{ label: id, url: 'https://' + id + '.test/' }],
      });
    }
    globalThis.messages = [];
    globalThis.actions = () => getPluginActions({
      api: chrome, createTab: () => messages.push('opened'), showToast: message => messages.push(message),
    });
    globalThis.old = (await actions())[0];
  });
  await click('Enter safe mode');
  await page.locator('#safe-note').waitFor();
  assert.equal(await page.locator('#choose').isDisabled(), true);
  assert.equal(await page.evaluate(async () => (await actions()).length), 0);
  assert.match(await page.evaluate(async () => { await old.run(); return messages.join(); }), /disabled/);
  assert.match(await page.evaluate(async () => {
    const { readPlugins, changePlugin } = await import('/sidebar-plugins.js');
    const [saved] = await readPlugins(chrome);
    try { await changePlugin(chrome, saved, 'approve', saved.current); }
    catch (error) { return error.message; }
    return '';
  }), /safe mode/);
  await page.locator('section article').first().getByText('Disable', { exact: true }).click();
  await page.getByText('Disabled', { exact: true }).waitFor();
  await click('Exit safe mode');
  await page.getByText('Enabled', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(async () => (await actions()).map(action => action.pluginId)), ['two']);
});

test('watching a local file stops at review, cancellation, permission loss or an explicit stop', { skip }, async t => {
  const page = await (await suite.browser()).newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await page.addInitScript(installFixture, { seed: seed() });
  await page.goto(await suite.base() + '/sidebar-plugins.html');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.evaluate(async () => {
    const { changePlugin } = await import('/sidebar-plugins.js');
    const plugin = { id: 'one', name: 'One', version: '1', actions: [{ label: 'News', url: 'https://one.test/' }] };
    const file = await (await navigator.storage.getDirectory()).getFileHandle('plugin.json', { create: true });
    globalThis.replace = async url => {
      const stream = await file.createWritable();
      await stream.write(JSON.stringify(url ? { ...plugin, version: '2', actions: [{ label: 'News', url }] } : plugin));
      await stream.close();
    };
    globalThis.showOpenFilePicker = async () => [file];
    await replace();
    await changePlugin(chrome, undefined, 'approve', plugin);
  });
  await click('Watch file');
  await page.getByText(/Watching One/).waitFor();
  await click('Stop watching');
  await page.evaluate(() => replace('https://two.test/'));
  await click('Watch file');
  await page.getByText('Review file changes').waitFor();
  assert.equal(await page.locator('#stop').isVisible(), false);
  assert.match(await page.textContent('#changes'), /Added 1 · Removed 1/);
  await click('Cancel');
  assert.equal(await page.textContent('section dd'), 'https://one.test/');
  await page.evaluate(() => replace());
  await click('Watch file');
  await page.getByText(/Watching One/).waitFor();
  await page.evaluate(() => replace('https://two.test/'));
  await page.getByText('Review file changes').waitFor();
  await click('Approve and enable');
  await page.locator('section dd').filter({ hasText: 'https://two.test/' }).waitFor();
  await page.evaluate(() => {
    globalThis.showOpenFilePicker = async () => [{ async getFile() { throw new Error('Permission lost'); } }];
  });
  await click('Watch file');
  await page.getByText('Permission lost').waitFor();
  assert.equal(await page.locator('#stop').isVisible(), false);
  assert.equal(await page.textContent('section dd'), 'https://two.test/');
});
