// Model the component blocker's recovery reload while a new document is in
// flight. Only local synthetic pages are used. Filtering stays enabled.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { CDP } from '../../script/benchmark_browsers.mjs';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-pending-'));
const requests = [];
let resume, failNext = true;
const server = createServer((req, res) => {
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
let context, cdp;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
      '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-port=0'],
  });
  const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  cdp = await CDP.connect(`ws://127.0.0.1:${port}${path}`);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const blocker = targetInfos.find(t => t.url === 'chrome-extension://blockjmkbacgjkknlgpkjjiijinjdanf/background.html');
  assert.ok(blocker, 'Missing built-in blocker');
  const session = await cdp.attach(blocker.targetId);
  await cdp.evaluate(session, "(async () => { const {background} = await import(chrome.runtime.getURL('js/start.js')); await background.default.isReadyPromise; })()");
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
  cdp?.socket.close();
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
