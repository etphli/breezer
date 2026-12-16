import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, collectErrors, executablePath, extensionRoot, skip } from './browser-test-utils.mjs';

// Exercise the actual worker module graph, extension CSP and permissions in
// one isolated profile. The private component bindings only exist in Breezer.
test('workspace tools start together with optional access off', { skip, timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'breezer-tools-'));
  const path = join(dir, 'extension');
  let context;
  t.after(async () => {
    await context?.close();
    await rm(dir, { recursive: true, force: true });
  });
  await cp(extensionRoot, path, { recursive: true });
  const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
  delete manifest.key;
  manifest.permissions = manifest.permissions.filter(name => !['settingsPrivate', 'nativeMessaging'].includes(name));
  manifest.background.service_worker = 'test-worker.js';
  await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(path, 'test-worker.js'), "import './background.js'; self.started = true;");
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', executablePath, headless: true, offline: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path });
  const root = 'chrome-extension://' + id + '/';
  const worker = context.serviceWorkers().find(w => w.url().startsWith(root))
    || await context.waitForEvent('serviceworker', { predicate: w => w.url().startsWith(root), timeout: 8000 });
  const status = await worker.evaluate(async () => ({
    started: self.started, grants: await chrome.permissions.getAll(),
    commands: (await chrome.commands.getAll()).map(command => command.name),
    scripts: await chrome.scripting.getRegisteredContentScripts(),
  }));
  assert.equal(status.started, true);
  assert.ok(status.commands.includes('switch-tabs'));
  assert.ok(status.commands.includes('switch-tabs-reverse'));
  for (const permission of ['history', 'declarativeNetRequestWithHostAccess', 'notifications']) {
    assert.ok(!status.grants.permissions.includes(permission), permission);
  }
  for (const origin of ['<all_urls>', 'http://*/*', 'https://*/*']) {
    assert.ok(!status.grants.origins.includes(origin), origin);
  }
  assert.deepEqual(status.scripts, []);
  const page = await context.newPage();
  const errors = collectErrors(page);
  page.setDefaultTimeout(5000);
  await page.goto(root + 'workspace.html#/settings');
  await page.locator('a[href="browser-setup.html"]').waitFor();
  const links = await page.locator('.settings-page a[href$=".html"]').evaluateAll(nodes => nodes.map(node => node.href));
  assert.ok(links.includes(root + 'link-routing.html'));
  assert.ok(links.includes(root + 'history-view.html'));
  const automation = page.locator('#automation-enabled');
  await page.locator('[data-category="privacy"]').first().click();
  await automation.waitFor();
  assert.equal(await automation.isChecked(), true);
  await automation.uncheck();
  await page.waitForFunction(async () => (await chrome.storage.local.get('breezerBrowserControlEnabled')).breezerBrowserControlEnabled === false);
  await worker.evaluate(() => chrome.storage.local.set({ breezerBrowserControlEnabled: true }));
  await page.waitForFunction(() => document.querySelector('#automation-enabled').checked);
  for (const url of new Set(links)) {
    assert.ok(url.startsWith(root), url);
    await page.goto(url);
    assert.ok(await page.locator('h1').count(), url);
  }
  // Merely visiting a tool must not turn on page access or request history.
  const after = await worker.evaluate(async () => ({
    grants: await chrome.permissions.getAll(),
    scripts: await chrome.scripting.getRegisteredContentScripts(),
  }));
  assert.deepEqual(after.grants.permissions.sort(), status.grants.permissions.sort());
  assert.deepEqual(after.grants.origins.sort(), status.grants.origins.sort());
  assert.deepEqual(after.scripts, []);
  assert.deepEqual(errors, []);
});
