import test from 'node:test';
import assert from 'node:assert/strict';
import { skip } from './browser-test-utils.mjs';

test('shipped CSP permits suggestion providers and management starts ungranted', { skip }, async t => {
  const { chromium, executablePath, extensionRoot } = await import('./browser-test-utils.mjs');
  const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const folder = await mkdtemp(join(tmpdir(), 'command-grants-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  const manifest = JSON.parse(await readFile(join(extensionRoot, 'manifest.json')));
  assert.ok(manifest.optional_permissions.includes('management'));
  assert.ok(!manifest.permissions.includes('management'));
  // Strip component-only settings and the background worker. Keep the exact
  // shipped CSP, optional permissions and host access for this isolated page.
  const { content_security_policy, optional_permissions, host_permissions, optional_host_permissions } = manifest;
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Command access fixture', version: '1', manifest_version: 3,
    content_security_policy, optional_permissions, host_permissions, optional_host_permissions,
  }));
  await writeFile(join(folder, 'check.html'), '<!doctype html><title>Check</title>');
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const page = await context.newPage();
  await page.goto('chrome-extension://' + id + '/check.html');
  const hits = [];
  await context.route('https://**/*', route => {
    hits.push(route.request().url());
    return route.fulfill({ json: ['', ['result']] });
  });
  assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['management'] })), false);
  for (const host of ['search.brave.com', 'en.wikipedia.org']) {
    const url = 'https://' + host + '/test?q=hello';
    assert.deepEqual(await page.evaluate(async url => {
      const result = await fetch(url, { credentials: 'omit', redirect: 'error' });
      return result.json();
    }, url), ['', ['result']]);
    assert.equal(hits.at(-1), url);
  }
});
