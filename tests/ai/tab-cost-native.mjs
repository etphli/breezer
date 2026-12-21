// Real minute alarms in a disposable candidate. No substitutions for
// browser CPU counters, timers, visibility or the warning action handlers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-cpu-'));
// Default Playwright launch emulates a foreground document in every tab.
const app = spawn(executablePath, [`--user-data-dir=${profile}`, '--remote-debugging-port=0',
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND', 'about:blank'],
{ stdio: 'ignore' });
const closed = once(app, 'exit');
let browser;
try {
  let endpoint;
  for (let i = 0; i < 200 && app.exitCode === null; i++) {
    const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n');
    if (path) { endpoint = `ws://127.0.0.1:${port}${path}`; break; }
    await delay(100);
  }
  assert.ok(endpoint, 'No debugging endpoint for test profile');
  browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
  const [context] = browser.contexts();
  await context.route('https://*.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>CPU test</title>' }));
  for (const host of ['first', 'second', 'burst']) {
    const page = await context.newPage();
    // A first-install restart can replace the document. Start the same
    // workload in its replacement, without lengthening the burst or run.
    const url = 'https://' + host + '.test/';
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && frame.url() === url) console.log('Document loaded', host);
    });
    await page.addInitScript(({ url, until }) => {
      if (location.href !== url || Date.now() >= until) return;
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const end = performance.now() + 10;
        while (performance.now() < end) { /* short bounded work slices */ }
        if (Date.now() < until) channel.port2.postMessage(0);
      };
      channel.port2.postMessage(0);
    }, { url, until: Date.now() + (host === 'burst' ? 78000 : 370000) });
    await page.goto(url);
  }
  const sidebar = await context.newPage();
  await sidebar.goto('chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/workspace.html#/sidebar');
  await sidebar.bringToFront();
  await sidebar.locator('#organize-tabs').waitFor();
  const tabs = await sidebar.evaluate(async () => (await chrome.tabs.query({ active: false }))
    .filter(tab => tab.url.endsWith('.test/')).map(tab => [tab.id, tab.url]));
  assert.equal(tabs.length, 3);
  for (const tab of context.pages().filter(page => page.url().endsWith('.test/'))) {
    // Visibility arrives asynchronously after selection. Hidden tabs have
    // no animation frames, so wait for the change with a bounded timer.
    await tab.waitForFunction(() => document.hidden, null, { polling: 100, timeout: 10000 });
  }
  console.log('Background tabs hidden', tabs);
  if (process.argv.includes('--timing')) await measureCalls(context, sidebar, tabs);
  else await checkAlarms(sidebar, tabs);
} finally {
  if (browser) {
    const session = await browser.newBrowserCDPSession();
    await session.send('Browser.close').catch(() => {});
    await browser.close();
  } else app.kill();
  await closed;
  await rm(profile, { recursive: true, force: true });
}

async function measureCalls(context, sidebar, tabs) {
  // Time the real native calls separately from the warning intervals.
  // This is wall time for query + sample, not renderer CPU or energy.
  const url = new URL('background.js', sidebar.url()).href;
  const worker = context.serviceWorkers().find(item => item.url() === url)
    || await context.waitForEvent('serviceworker', { predicate: item => item.url() === url, timeout: 15000 });
  const timings = await worker.evaluate(async ids => {
    const elapsed = [];
    try {
      for (let i = 0; i < 21; i++) {
        const start = performance.now();
        const background = await chrome.tabs.query({ active: false, discarded: false, windowType: 'normal' });
        const batch = background.filter(tab => ids.includes(tab.id));
        if (batch.length !== ids.length) throw new Error('Missing background tab');
        await chrome.breezerPrivate.getTabCpu(batch.map(tab => tab.id), false);
        elapsed.push(performance.now() - start);
      }
      // A new interval returns no percentage until it is 45 seconds old.
      const tracked = await chrome.breezerPrivate.getTabCpu(ids, true);
      if (tracked.length !== ids.length) throw new Error('Missing CPU intervals');
    } finally {
      await chrome.breezerPrivate.getTabCpu([], false);
    }
    return elapsed.sort((a, b) => a - b);
  }, tabs.map(([id]) => id));
  console.log('Native query and sample (3 tabs, 21 calls, ms)', { median: timings[10], p95: timings[19] });
}

async function checkAlarms(sidebar, tabs) {
  await sidebar.evaluate(() => {
    globalThis.samples = [];
    chrome.storage.session.onChanged.addListener(changes => {
      const value = changes['breezer.tabCost.samples']?.newValue;
      if (value) samples.push(value.rows.map(({ tabId, streak, percent }) => ({ tabId, streak, percent })));
    });
    return chrome.storage.local.set({ 'breezer.tabCost.enabled': true });
  });
  await sidebar.waitForFunction(async () => (await chrome.alarms.get('breezer-tab-cost'))?.periodInMinutes === 1,
    null, { timeout: 15000, polling: 300 });
  for (let round = 1; round <= 6; round++) {
    await sidebar.waitForFunction(round => samples.length >= round, round, { timeout: 90000, polling: 1000 });
    const rows = await sidebar.evaluate(() => samples.at(-1));
    console.log('sample', round, rows);
    if (rows.filter(row => row.streak === 3).length === 2) break;
  }
  const burst = tabs.find(([, url]) => url === 'https://burst.test/')[0];
  assert.equal(await sidebar.evaluate(id => samples.some(rows =>
    rows.some(row => row.tabId === id && row.streak >= 3)), burst), false);
  const qualified = await sidebar.evaluate(() => samples.at(-1).filter(row => row.streak === 3).length);
  assert.equal(qualified, 2, 'Fixture did not produce two qualifying CPU intervals');
  const warning = sidebar.locator('.tab-cost-warning');
  await warning.waitFor({ timeout: 5000 });
  const first = await warning.innerText();
  assert.match(first, /first\.test|second\.test/);
  await warning.getByText('Keep running').click();
  await sidebar.waitForFunction(text => document.querySelector('.tab-cost-warning')?.innerText &&
    document.querySelector('.tab-cost-warning').innerText !== text, first, { timeout: 5000 });
  assert.match(await warning.innerText(), /first\.test|second\.test/);
  await warning.getByText('Sleep').click();
  await sidebar.waitForFunction(() => !document.querySelector('.tab-cost-warning'));
  // Discard replaces WebContents and can change the Chromium tab ID.
  // Assert the actual URL that slept and the original tab kept running.
  const result = await sidebar.evaluate(async () => {
    const keep = (await chrome.storage.session.get('breezer.tabCost.keep'))['breezer.tabCost.keep'];
    return (await chrome.tabs.query({})).filter(tab => tab.url.endsWith('.test/'))
      .map(tab => ({ url: tab.url, kept: keep.includes(tab.id), discarded: tab.discarded }));
  });
  assert.equal(result.length, 3);
  for (const tab of result) {
    const kept = first.includes(new URL(tab.url).hostname);
    assert.equal(tab.kept, kept, tab.url);
    assert.equal(tab.discarded, !kept && !tab.url.includes('burst'), tab.url);
  }
  await sidebar.evaluate(() => chrome.storage.local.set({ 'breezer.tabCost.enabled': false }));
  await sidebar.waitForFunction(async () => !(await chrome.alarms.get('breezer-tab-cost')));
  console.log('PASS native sustained warning, short burst exclusion, keep, sleep, disable');
}
