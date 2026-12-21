// Verify network activity, including restored pins, in a fresh user data root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { CDP } from '../../script/benchmark_browsers.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-restore-'));
const requests = [];
const server = createServer((request, response) => {
  if (!['/active', '/ordinary', '/pin'].includes(request.url)) return response.writeHead(404).end();
  requests.push(request.url);
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<title>' + request.url.slice(1) + '</title>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const settings = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/browser-setup.html';
let context, app, exited, cdp;
async function prepare() {
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true,
    ignoreDefaultArgs: ['about:blank', '--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  context.setDefaultTimeout(10000);
}

try {
  await prepare();
  const setup = await context.newPage();
  await setup.goto(settings);
  await setup.evaluate(async origin => {
    for (const path of ['/pin', '/ordinary', '/active']) {
      await chrome.tabs.create({ active: true, pinned: path === '/pin', url: origin + path });
    }
  }, origin);
  await setup.waitForFunction(async base => {
    const tabs = (await chrome.tabs.query({})).filter(tab => tab.url.startsWith(base));
    return tabs.length === 3 && tabs.every(tab => tab.status === 'complete') &&
      tabs.some(tab => tab.active && tab.url === base + '/active');
  }, origin, { polling: 100 });
  await setup.close();
  await delay(2500);
  await context.close();
  console.log('Setup navigation requests', requests);
  assert.deepEqual([...new Set(requests)].sort(), ['/active', '/ordinary', '/pin']);
  requests.length = 0;
  // Connecting Playwright to all page targets can itself wake sleeping
  // pages. Leave them alone and inspect only the component service worker.
  app = spawn(executablePath, [`--user-data-dir=${profile}`, '--headless=new', '--remote-debugging-port=0',
    '--restore-last-session', '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--disable-background-networking', '--use-mock-keychain',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'], { stdio: 'ignore' });
  exited = once(app, 'exit');
  for (let i = 0; i < 150 && !requests.includes('/active'); i++) await delay(100);
  await delay(3000);
  console.log('Requests before selection', requests);
  assert.deepEqual(requests, ['/active']);
  const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  cdp = await CDP.connect(`ws://127.0.0.1:${port}${path}`);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const worker = targetInfos.find(item => item.url === new URL('background.js', settings).href);
  assert.ok(worker, 'The built-in component worker must be active');
  const session = await cdp.attach(worker.targetId);
  const tabs = await cdp.evaluate(session, 'chrome.tabs.query({})');
  const restored = tabs.filter(tab => tab.url.startsWith(origin + '/'));
  assert.equal(restored.length, 3);
  for (const path of ['/ordinary', '/pin']) {
    const target = restored.find(tab => tab.url === origin + path);
    assert.equal(target.pinned, path === '/pin');
    assert.ok(Number.isInteger(target.id));
    await cdp.evaluate(session, `chrome.tabs.update(${target.id}, { active: true })`);
    for (let i = 0; i < 100 && !requests.includes(path); i++) await delay(100);
    assert.equal(requests.at(-1), path);
  }
  assert.deepEqual(requests, ['/active', '/ordinary', '/pin']);
  console.log('PASS zero background document requests before activation, one request per selected tab');
} finally {
  if (cdp) {
    await cdp.send('Browser.close').catch(() => app.kill());
    cdp.socket.close();
  } else if (app) app.kill();
  if (exited) await exited;
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
