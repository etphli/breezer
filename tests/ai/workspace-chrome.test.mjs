import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';

import { downloadSpeed, sidebarAddress, windowsUpdate } from '../../features/ai/extension/workspace-chrome.js';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const installer = 'Breezer-Windows-x64-Setup.exe';
const download = `https://github.com/etphli/breezer/releases/download/v1.3.6/${installer}`;
const asset = (name, url) => ({ state: 'uploaded', size: 128, name, browser_download_url: url });
const available = {
  draft: false, prerelease: false, tag_name: 'v1.3.6',
  assets: [
    { ...asset(installer, download), digest: 'sha256:' + 'a'.repeat(64) },
    asset(installer + '.sha256', download + '.sha256'),
  ],
};

test('Windows update notices require a newer stable release and both complete installer assets', () => {
  assert.deepEqual(windowsUpdate(available, '1.3.5'), { version: '1.3.6', download });
  for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: 'v1.3.6-beta.1' }]) {
    assert.equal(windowsUpdate({ ...available, ...patch }, '1.3.5'), null);
  }
  assert.equal(windowsUpdate(available, '1.3.6'), null);
  assert.equal(windowsUpdate(available, '1.4.0'), null);
  assert.equal(windowsUpdate({ ...available, assets: [available.assets[0]] }, '1.3.5'), null);
  for (const index of [0, 1]) for (const patch of [
    { state: 'starter' }, { size: 0 }, { browser_download_url: 'https://example.test/setup' },
  ]) {
    const assets = structuredClone(available.assets);
    Object.assign(assets[index], patch);
    assert.equal(windowsUpdate({ ...available, assets }, '1.3.5'), null);
  }
  assert.equal(windowsUpdate({ ...available, assets: [
    { ...available.assets[0], digest: 'sha256:unavailable' }, available.assets[1],
  ] }, '1.3.5'), null);
});

test('the sidebar address keeps the URL prefix and removes credentials from the editable text', () => {
  const own = 'chrome-extension://breezer';
  const show = (url, extra) => sidebarAddress({ url, ...extra }, own);
  assert.deepEqual(show('https://www.example.com/a/b?c=1#d'), {
    value: 'https://www.example.com/a/b?c=1#d', label: 'www.example.com/a/b?c=1#d',
  });
  assert.deepEqual(show('https://user:secret@example.com/'), {
    value: 'https://example.com/', label: 'example.com',
  });
  assert.equal(show('http://example.com:8080/x').label, 'http://example.com:8080/x');
  assert.equal(show('chrome://extensions/').label, 'chrome://extensions');
  assert.equal(show('file:///tmp/a.pdf').label, 'file:///tmp/a.pdf');
  assert.equal(show(`${own}/workspace.html#/settings/layout`).label, 'Breezer Settings');
  assert.equal(show(`${own}/whats-new.html`, { title: 'What’s new' }).label, 'What’s new');
  for (const empty of ['', 'about:blank', 'chrome://newtab/', `${own}/newtab.html`, 'not a url']) assert.equal(show(empty), null);
  assert.equal(sidebarAddress({ url: '', pendingUrl: 'https://pending.test/' }, own), null);
  assert.equal(sidebarAddress(undefined, own), null);
});

let chromium;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const executablePath = process.env.BREEZER_TEST_BROWSER
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
const skip = !chromium ? 'playwright is not installed' : executablePath && !existsSync(executablePath) && 'browser is missing';
const contentTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };

async function startServer() {
  const root = resolve('features/ai/extension');
  const server = createServer(async (req, res) => {
    const path = resolve(root, '.' + new URL(req.url, 'http://127.0.0.1').pathname);
    try {
      if (!path.startsWith(root + '/')) throw new Error('Outside fixture');
      const content = await readFile(path);
      res.setHeader('Content-Type', contentTypes[extname(path)] || 'application/octet-stream');
      res.end(content);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('sidebar checks once, offers restart after a validated reply, and edits and submits the address in the sidebar only when enabled', { skip }, async () => {
  const server = await startServer();
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 230, height: 720 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript({ content: `
      (${installFixture})(${JSON.stringify({ seed: seed(), bridge: true })});
      const event = () => {
        const listeners = [];
        return { addListener: fn => listeners.push(fn), emit: data => listeners.forEach(fn => fn(data)) };
      };
      window.updatePort = {
        sent: [],
        onMessage: event(),
        onDisconnect: event(),
        postMessage: msg => updatePort.sent.push(msg),
        disconnect() {},
      };
      chrome.runtime.connect = () => updatePort;
      chrome.breezerPrivate.queryOmnibox = async ({ text }) => ({
        revision: 7, done: true, matches: text ? [{
          kind: 'search', contents: text, description: 'Search', fillIntoEdit: text, isDefault: true,
        }] : [],
      });
      chrome.breezerPrivate.openOmnibox = async request => fx.calls.push(['openOmnibox', request]);
    ` });
    await page.goto(`http://127.0.0.1:${server.address().port}/workspace.html#/sidebar?w=7`);
    const address = page.getByRole('combobox', { name: 'Search or type an address' });
    const restart = page.getByRole('button', { name: 'Restart', exact: true });
    await address.waitFor();
    assert.equal(await restart.isVisible(), false);
    await page.waitForFunction(() => updatePort.sent.length === 1);
    assert.equal(await page.evaluate(() => updatePort.sent[0].type), 'update-check');
    await page.evaluate(() => updatePort.onMessage.emit({
      id: updatePort.sent[0].id, ok: true, value: { available: true, version: '1.3.6' },
    }));
    await restart.waitFor();
    assert.equal(await page.locator('#sidebar-update-status').textContent(), 'Update ready');
    assert.equal(await page.evaluate(() => updatePort.sent.length), 1);
    await restart.click();
    assert.deepEqual(await page.evaluate(() => updatePort.sent.map(value => value.type)), ['update-check', 'update-install']);
    await page.evaluate(() => updatePort.onDisconnect.emit());
    await page.getByRole('button', { name: 'Check again' }).waitFor();
    assert.equal(await restart.isVisible(), false);
    const status = await page.locator('#sidebar-update-status').boundingBox();
    const retry = await page.locator('#sidebar-update-check').boundingBox();
    assert.ok(retry.y >= status.y + status.height, 'retry sits below the message at narrow widths');
    assert.equal(await page.evaluate(() => updatePort.sent.length), 2, 'installation never replays');
    const modules = await page.evaluate(() => performance.getEntriesByType('resource').map(r => new URL(r.name).pathname.split('/').pop()));
    assert.ok(modules.includes('address-suggestions.js'));
    assert.deepEqual(modules.filter(name => ['settings.js', 'newtab.js'].includes(name)), []);
    const dock = page.locator('#space-dock');
    await page.locator('.sidebar').evaluate(node => { node.dataset.spaceDock = 'alternate'; });
    assert.equal(await dock.locator('.space-dots').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.ok((await dock.locator('.space-dot').first().boundingBox()).height <= 28);
    const extensions = page.getByRole('button', { name: 'Extensions', exact: true });
    await extensions.click();
    await page.waitForFunction(() => fx.tabs.some(tab => tab.url === 'chrome://extensions/'));
    await page.evaluate(() => { chrome.breezerPrivate.showExtensionsMenu = callback => { fx.calls.push(['showExtensionsMenu']); callback(); }; });
    const opened = await page.evaluate(() => fx.tabs.length);
    await extensions.click();
    assert.equal(await page.evaluate(() => fx.calls.filter(([name]) => name === 'showExtensionsMenu').length), 1);
    assert.equal(await page.evaluate(() => fx.tabs.length), opened, 'the native menu needs no extensions page');
    // The address follows the selected tab, including its own navigation.
    const url = page.locator('.sidebar-address-display');
    const target = await page.evaluate(async () => {
      const tab = fx.tabs.find(tab => tab.windowId === 7 && !tab.active && tab.url.startsWith('https://'));
      await chrome.tabs.update(tab.id, { active: true });
      return tab;
    });
    const host = new URL(target.url).host;
    await page.waitForFunction(host => document.querySelector('.sidebar-address-display').textContent.startsWith(host), host);
    await page.evaluate(id => {
      const tab = fx.tabs.find(tab => tab.id === id);
      tab.url = 'https://login.accounts.a-very-long-subdomain.example.com/one/two?three=four';
      fx.fire('tabs.onUpdated', id, { url: tab.url }, { ...tab });
    }, target.id);
    const longURL = 'https://login.accounts.a-very-long-subdomain.example.com/one/two?three=four';
    await page.waitForFunction(expected => document.querySelector('#sidebar-address').value === expected, longURL);
    assert.deepEqual(await url.evaluate(node => ({
      text: node.textContent, direction: getComputedStyle(node).direction,
      ellipsis: getComputedStyle(node).textOverflow, clipped: node.scrollWidth > node.clientWidth,
    })), { text: longURL.slice(8), direction: 'ltr', ellipsis: 'ellipsis', clipped: true });
    await address.click();
    assert.equal(await address.inputValue(), longURL);
    await address.fill('weather in Sydney');
    const options = page.getByRole('listbox', { name: 'Address suggestions' });
    await options.waitFor();
    assert.equal(await address.getAttribute('aria-expanded'), 'true');
    await page.evaluate(() => fx.fire('tabs.onReplaced', 999, 998));
    assert.equal(await address.inputValue(), 'weather in Sydney', 'a replacement elsewhere leaves the draft intact');
    const evidence = process.env.BREEZER_AI_EVIDENCE;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: resolve(evidence, 'sidebar-inline-address.png') });
    }
    await address.press('Enter');
    await page.waitForFunction(() => fx.calls.some(([name]) => name === 'openOmnibox'));
    assert.deepEqual(await page.evaluate(() => fx.calls.find(([name]) => name === 'openOmnibox')[1]), {
      text: 'weather in Sydney', revision: 7, index: 0, tabId: target.id,
    });
    await page.waitForFunction(() => document.activeElement.id !== 'sidebar-address');
    assert.equal(await address.inputValue(), longURL);
    await page.evaluate(() => document.dispatchEvent(new Event('breezer-focus-sidebar-address')));
    await address.fill('discard this');
    await address.press('Escape');
    await address.press('Escape');
    assert.equal(await address.inputValue(), longURL);
    const label = await url.textContent();
    await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { sidebarSearch: false } }));
    await address.waitFor({ state: 'hidden' });
    assert.equal(await extensions.isVisible(), false);
    assert.equal(await page.locator('#sidebar-address-row').evaluate(row => row.offsetHeight), 0);
    assert.equal(await page.locator('#sidebar-ai, #sidebar-split').count(), 0);
    await page.evaluate(id => {
      const tab = fx.tabs.find(tab => tab.id === id);
      tab.url = 'https://changed.test/';
      fx.fire('tabs.onUpdated', id, { url: tab.url }, { ...tab });
    }, target.id);
    assert.equal(await url.textContent(), label, 'nothing follows tabs while it is off');
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
});

test('download throughput uses monotonic elapsed time and resets between transfers', () => {
  const samples = new Map();
  const rate = (bytesReceived, now, extra) => downloadSpeed(samples,
    { id: 5, state: 'in_progress', bytesReceived, ...extra }, now);
  assert.equal(rate(100, 0), '');
  assert.equal(rate(200, 200), '');
  assert.equal(rate(1124, 1000), '1 KB/s');
  assert.equal(rate(1124, 1050), '1 KB/s');
  assert.equal(rate(1124 + 2 ** 21, 3000), '1.0 MB/s');
  assert.equal(rate(10, 4000), '');
  assert.equal(rate(11, 4500), '2 B/s');
  assert.equal(rate(11, 5000, { paused: true }), '');
  assert.equal(rate(11, 7000), '');
  assert.equal(rate(5000, 14000), '');
  assert.equal(rate(5000, 15000, { state: 'complete' }), '');
  assert.equal(samples.size, 0);
});

test('the downloads footer follows browser state and keeps actions on eligible downloads', { skip }, async () => {
  const server = await startServer();
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 230, height: 720 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript({ content: `
      (${installFixture})(${JSON.stringify({ seed: seed(), bridge: true })});
      const listeners = new Map();
      const event = name => ({
        addListener: listener => listeners.set(name, listener),
        removeListener: () => listeners.delete(name),
      });
      const items = [];
      window.changeDownloads = (rows, event = 'changed') => {
        items.splice(0, items.length, ...rows);
        if (event === 'changed') {
          for (const item of rows) listeners.get(event)?.({ id: item.id, state: { current: item.state } });
        } else if (event) listeners.get(event)?.();
      };
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async text => fx.calls.push(['copy', text]),
      } });
      chrome.downloads = {
        showDefaultFolder: () => fx.calls.push(['folder']),
        search: async ({ id, state, endedAfter }) => items.filter(item =>
          state !== 'interrupted' && (id == null || id === item.id) && (!state || item.state === state) && (!endedAfter || item.endTime > endedAfter)),
        onCreated: event('created'), onChanged: event('changed'), onErased: event('erased'),
        pause: id => fx.calls.push(['pause', id]),
        resume: id => fx.calls.push(['resume', id]),
        open: id => fx.calls.push(['open', id]),
        show: id => fx.calls.push(['show', id]),
      };
    ` });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/workspace.html#/sidebar?w=7`);
    await page.locator('.sidebar').waitFor();
    const trigger = page.locator('#sidebar-downloads');
    const panel = page.locator('#sidebar-download-panel');
    assert.equal(await trigger.isVisible(), false);
    const known = {
      id: 1, filename: 'C:\\Downloads\\sample.txt', state: 'in_progress', bytesReceived: 256,
      totalBytes: 1024, exists: true, danger: 'safe', paused: false,
    };
    const unknown = { ...known, id: 2, filename: '/test/unknown.txt', totalBytes: -1 };
    const blocked = { ...known, id: 3, filename: '/test/review.txt', danger: 'file' };
    const privateItem = { ...known, id: 4, filename: '/test/private.txt', incognito: true };
    const show = (rows, event) => page.evaluate(([rows, event]) => changeDownloads(rows, event), [rows, event]);
    await show([privateItem], 'created');
    assert.equal(await trigger.isVisible(), false);
    await show([known, unknown, blocked, privateItem], 'created');
    assert.equal(await panel.locator('.download-row').count(), 0, 'avoid constructing hidden progress rows');
    await trigger.click();
    const item = filename => panel.locator('.download-row').filter({ hasText: filename });
    const sample = item('sample.txt');
    const streaming = item('unknown.txt');
    await sample.waitFor();
    assert.deepEqual(await panel.locator('.download-name').allTextContents(), ['review.txt', 'unknown.txt', 'sample.txt']);
    assert.equal(await item('private.txt').count(), 0);
    assert.equal(await sample.locator('progress').getAttribute('value'), '25');
    assert.equal(await streaming.locator('progress').getAttribute('value'), null);
    assert.equal(await item('review.txt').getByText('Check Downloads').isVisible(), true);
    assert.equal(await item('review.txt').getByRole('button').count(), 0);
    await show([{ ...known, bytesReceived: 512 }, unknown, blocked], null);
    await sample.locator('progress[value="50"]').waitFor();
    assert.match(await sample.locator('.download-status').innerText(), /B\/s/);
    await sample.getByRole('button', { name: 'Pause' }).click();
    await show([{ ...known, bytesReceived: 512, paused: true, canResume: true },
      { ...unknown, paused: true, canResume: false }]);
    await sample.getByRole('button', { name: 'Resume' }).click();
    assert.equal(await streaming.getByText(/^Paused/).isVisible(), true);
    assert.equal(await streaming.getByRole('button').count(), 0);
    assert.equal(await streaming.locator('progress').isVisible(), false);

    const endTime = await page.evaluate(() => new Date().toISOString());
    const interrupted = { ...known, state: 'interrupted', exists: false, canResume: true };
    await show([interrupted, { ...interrupted, id: 2, filename: unknown.filename, canResume: false },
      { ...interrupted, id: 3, filename: blocked.filename, danger: 'file' },
      { ...interrupted, id: 9, filename: '/test/canceled.txt', error: 'USER_CANCELED' },
      { ...interrupted, id: 4, filename: privateItem.filename, incognito: true }]);
    await sample.getByText('Interrupted', { exact: true }).waitFor({ timeout: 1500 });
    assert.equal(await item('canceled.txt').count(), 0);
    assert.equal(await trigger.getAttribute('aria-label'), 'Downloads');
    assert.equal(await item('private.txt').count(), 0);
    assert.equal(await item('review.txt').getByRole('button').count(), 0);
    assert.equal(await streaming.getByRole('button').count(), 0);
    assert.deepEqual(await sample.getByRole('button').allTextContents(), ['Resume']);
    if (process.env.BREEZER_RESUME_EVIDENCE) await panel.screenshot({ path: process.env.BREEZER_RESUME_EVIDENCE });
    await sample.getByRole('button', { name: 'Resume' }).click();
    const complete = { ...known, state: 'complete', endTime };
    await show([complete, { ...unknown, state: 'complete', endTime, exists: false }]);
    await sample.getByRole('button', { name: 'Show in folder' }).click();
    await sample.getByRole('button', { name: 'Open' }).click();
    assert.equal(await streaming.getByText('File missing').isVisible(), true);
    assert.equal(await streaming.getByRole('button').count(), 0);
    assert.deepEqual((await page.evaluate(() => fx.calls)).filter(([name]) =>
      ['pause', 'resume', 'show', 'open'].includes(name)), [['pause', 1], ['resume', 1], ['resume', 1], ['show', 1], ['open', 1]]);
    const bounds = await panel.boundingBox();
    const buttonBounds = await trigger.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 230);
    assert.ok(Math.abs(buttonBounds.y - (bounds.y + bounds.height) - 5) <= 1, 'panel opens immediately above the footer');
    const archive = { ...complete, filename: '/test/Photos.ZIP', url: 'https://example.test/photos.zip' };
    await show([archive]);
    const photos = item('Photos.ZIP');
    await photos.getByRole('button', { name: 'Reveal archive' }).click();
    await panel.getByRole('button', { name: 'Open downloads folder' }).click();
    await photos.getByRole('button', { name: 'Copy source URL' }).click();
    await panel.getByText('Source URL copied').waitFor();
    await photos.getByRole('button', { name: 'Copy file path' }).click();
    await panel.getByText('File path copied').waitFor();
    assert.deepEqual((await page.evaluate(() => fx.calls)).filter(([name]) =>
      ['show', 'folder', 'copy'].includes(name)).slice(-4),
      [['show', 1], ['folder'], ['copy', archive.url], ['copy', archive.filename]]);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    for (const [query, expected] of [
      ['?utm_source=mail&item=1&item=2#photo', '?item=1&item=2#photo'],
      ['?sig=1&utm_source=mail', '?sig=1&utm_source=mail'],
    ]) {
      await show([{ ...archive, url: archive.url + query }]);
      await photos.getByRole('button', { name: 'Copy source URL' }).click();
      assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'copy').at(-1)),
        ['copy', archive.url + expected]);
    }
    for (const url of ['file:///test/private', 'chrome://settings/', 'https://user:pass@example.test/', 'invalid']) {
      await show([{ ...archive, url }]);
      assert.equal(await photos.getByRole('button', { name: 'Copy source URL' }).count(), 0);
    }
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('Clipboard denied'); };
    });
    await photos.getByRole('button', { name: 'Copy file path' }).click();
    await panel.locator('#sidebar-download-error').waitFor();
    assert.equal(await panel.locator('.download-copied').textContent(), '');
    await show([{ ...archive, danger: 'file' }]);
    assert.equal(await photos.getByRole('button').count(), 0);
    await page.evaluate(() => {
      delete navigator.clipboard.writeText;
      delete chrome.downloads.show;
    });
    await show([{ ...complete, id: 6, url: archive.url }]);
    assert.deepEqual(await sample.getByRole('button').allTextContents(), ['Open']);
    await page.clock.fastForward(16000);
    assert.equal(await sample.getByText('Complete', { exact: true }).isVisible(), true);
    await page.keyboard.press('Escape');
    await trigger.waitFor({ state: 'hidden' });

    await show([known], 'created');
    await trigger.click();
    await panel.waitFor();
    await page.setViewportSize({ width: 55, height: 720 });
    await panel.waitFor({ state: 'hidden' });
    await trigger.click();
    assert.equal(await panel.isVisible(), false);
    await page.waitForFunction(() => fx.tabs.some(tab => tab.url === 'chrome://downloads/'));
    await show([], 'erased');
    await trigger.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 230, height: 720 });
    await show([interrupted, { ...interrupted, id: 4, filename: privateItem.filename, incognito: true }]);
    await trigger.click();
    await sample.getByText('Interrupted', { exact: true }).waitFor();
    // The reloaded sidebar receives no new download events.
    await page.addInitScript(rows => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState !== 'interactive') return;
        window.changeDownloads(rows, null);
        if (sessionStorage.getItem('pauseLookup')) {
          sessionStorage.removeItem('pauseLookup');
          const search = chrome.downloads.search;
          chrome.downloads.search = query => {
            if (query.id == null) return search(query);
            window.pendingLookup = true;
            return new Promise(() => {});
          };
        }
      });
    }, [interrupted, { ...interrupted, id: 4, filename: privateItem.filename }]);
    await page.evaluate(() => sessionStorage.setItem('pauseLookup', '1'));
    await page.reload();
    await page.waitForFunction(() => window.pendingLookup, null, { timeout: 3000 });
    await page.reload();
    await trigger.click({ timeout: 3000 });
    await sample.getByRole('button', { name: 'Resume' }).waitFor({ timeout: 3000 });
    assert.equal(await item('private.txt').count(), 0, 'no private ID survived reload');
    await page.keyboard.press('Escape');
    await page.clock.fastForward(16000);
    await trigger.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
});
