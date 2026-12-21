// Model the component blocker's recovery reload while a new document is in
// flight. Only local synthetic pages are used. Filtering stays enabled.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { readyBlocker } from './blocker-ready.mjs';
import { CDP } from '../../script/benchmark_browsers.mjs';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-pending-'));
const requests = [];
let stopInitial, resume, failNext = true, attempts = 0;
const server = createServer((req, res) => {
  if (req.url === '/retained') {
    if (++attempts === 1) {
      // HTTP 204 ends the navigation without committing a document.
      stopInitial = () => res.writeHead(204).end();
      return;
    }
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Retried</title>');
  }
  if (req.url === '/failed' && failNext) return res.destroy();
  if (!['/previous', '/destination', '/stable', '/failed'].includes(req.url)) return res.writeHead(404).end();
  requests.push(req.url);
  const send = () => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<title>' + req.url.slice(1) + '</title>');
  };
  if (req.url === '/destination' && !resume) resume = send;
  else send();
});
let context, cdp, browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  // Defer Playwright attachment to keep the initial document untouched.
  browser = spawn(executablePath, ['--user-data-dir=' + profile, '--headless',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    if (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')) break;
    await delay(50);
  }
  const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  cdp = await CDP.connect(`ws://127.0.0.1:${port}${path}`);
  const session = await readyBlocker(cdp);
  // Cancel the first browser-initiated load in an untouched tab. Chromium
  // retains this pending entry even though there is no request to protect.
  const retained = origin + '/retained';
  await cdp.send('Target.createTarget', { url: retained });
  for (let i = 0; !attempts && i < 100; i++) await delay(50);
  assert.equal(attempts, 1);
  const id = await cdp.evaluate(session, `chrome.tabs.query({}).then(tabs => tabs.find(t => t.pendingUrl === ${JSON.stringify(retained)}).id)`);
  stopInitial();
  const inspect = () => cdp.evaluate(session, `chrome.tabs.get(${id}).then(({ pendingUrl, url, status }) => ({ pendingUrl, url, status }))`);
  let tab = await inspect();
  for (let i = 0; tab.status === 'loading' && i < 100; i++) { await delay(50); tab = await inspect(); }
  console.log('Stopped initial navigation', tab);
  assert.equal(tab.status, 'complete');
  assert.equal(tab.pendingUrl, retained);
  await cdp.evaluate(session, `chrome.tabs.reload(${id})`);
  for (let i = 0; i < 100 && (await inspect()).url !== retained; i++) await delay(50);
  assert.equal((await inspect()).url, retained);
  assert.equal(attempts, 2);
  console.log('PASS recovery of a retained first navigation');
  context = (await chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`)).contexts()[0];
  const page = await context.newPage();
  const stable = await context.newPage();
  await stable.goto(origin + '/stable');
  await page.goto(origin + '/previous');
  // A failed request must not suppress future recovery. Wait for the
  // error document so that the reload is issued after navigation ends.
  const failed = await context.newPage();
  await assert.rejects(failed.goto(origin + '/failed'), /ERR_EMPTY_RESPONSE/);
  await failed.waitForFunction(() => document.documentURI.startsWith('chrome-error:'));
  failNext = false;
  const recovered = failed.waitForResponse(origin + '/failed', { timeout: 10000 });
  await cdp.evaluate(session, `(async url => {
    const tab = (await chrome.tabs.query({})).find(t => t.url === url);
    if (!tab) throw Error('Missing failed test tab');
    await chrome.tabs.reload(tab.id);
  })(${JSON.stringify(origin + '/failed')})`);
  assert.equal((await recovered).status(), 200);
  await failed.waitForFunction(() => document.title === 'failed');
  console.log('PASS recovery reload after failure');
  requests.length = 0;
  const navigation = page.goto(origin + '/destination', { timeout: 15000 })
    .then(response => response.status(), error => error.message);
  for (let i = 0; i < 100 && !resume; i++) await delay(50);
  assert.ok(resume, 'Destination has not reached the loopback server');
  await cdp.evaluate(session, `(async base => {
    const tabs = await chrome.tabs.query({});
    const changing = tabs.find(tab => tab.url === base + '/previous');
    const stable = tabs.find(tab => tab.url === base + '/stable');
    if (changing?.pendingUrl !== base + '/destination' || !stable) throw Error('Missing test tabs');
    await Promise.all([chrome.tabs.reload(changing.id), chrome.tabs.reload(stable.id)]);
  })(${JSON.stringify(origin)})`);
  resume();
  resume = undefined;
  const result = await navigation;
  for (let i = 0; i < 100 && !requests.includes('/stable'); i++) await delay(50);
  console.log({ result, requests, finalUrl: page.url() });
  assert.equal(result, 200);
  assert.equal(page.url(), origin + '/destination');
  assert.deepEqual(requests.sort(), ['/destination', '/stable']);
} finally {
  resume?.();
  await context?.browser()?.close().catch(() => {});
  await cdp?.send('Browser.close', {}, undefined, 2000).catch(() => {});
  cdp?.socket.close();
  if (browser && browser.exitCode === null && !browser.signalCode) {
    const kill = setTimeout(() => browser.kill(), 3000);
    await once(browser, 'exit');
    clearTimeout(kill);
  }
  server.close();
  await rm(profile, { recursive: true, force: true });
}
