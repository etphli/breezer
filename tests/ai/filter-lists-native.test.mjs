import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, executablePath, skip, extensionRoot, serve } from './browser-test-utils.mjs';

test('Chromium enforces only the selected initiator and restores embedded requests', {
  skip,
  timeout: 30000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'filter-lists-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ['filter-lists.html', 'filter-lists.css', 'filter-lists-page.js', 'filter-lists.js', 'link-routing.css']) {
    await copyFile(join(extensionRoot, name), join(dir, name));
  }
  // Pregrant the fixture hosts so no native confirmation dialog is needed.
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Filter fixture', version: '1',
    permissions: ['storage', 'declarativeNetRequestWithHostAccess'],
    host_permissions: ['http://*.news.example/*', 'https://*.news.example/*', 'http://*.ads.example/*', 'https://*.ads.example/*'],
  }));
  const site = await serve({ handle(url, response) {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    response.end('ok');
    return true;
  } });
  t.after(() => site.close());
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-proxy-server', '--host-resolver-rules=MAP *.example 127.0.0.1'],
  });
  t.after(() => context.close());
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
  context.setDefaultTimeout(5000);
  const editor = await context.newPage();
  await editor.goto(`chrome-extension://${id}/filter-lists.html`);
  await editor.fill('#sites', 'news.example');
  await editor.fill('#blocked', 'ads.example');
  await editor.click('#apply');
  await editor.locator('#status').filter({ hasText: /./ }).waitFor();
  assert.match(await editor.textContent('#status'), /saved/);
  const page = await context.newPage();
  const url = host => site.base.replace('127.0.0.1', host + '.example');
  const load = () => page.evaluate(target => fetch(target).then(r => r.text(), () => 'blocked'), url('ads'));
  await page.goto(url('elsewhere'));
  assert.equal(await load(), 'ok');
  await page.goto(url('news'));
  assert.equal(await load(), 'blocked');
  const direct = await context.newPage();
  await direct.goto(url('ads'));
  assert.equal(await direct.textContent('body'), 'ok');
  await editor.reload();
  await editor.click('#disable');
  await editor.getByText(/Filters disabled/).waitFor();
  assert.equal(await load(), 'ok');
});
