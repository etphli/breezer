// Native acceptance in a disposable Linux desktop. The operator controls apt.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { CDP } from '../script/benchmark_browsers.mjs';

assert.ok(process.platform === 'linux' && process.arch === 'x64' && process.getuid() !== 0,
  'Use a disposable Linux x86-64 desktop account without root privileges');
const [current, upgrade, ...extra] = process.argv.slice(2);
assert.ok(current && !extra.length, 'Pass the installed release version and optionally a newer release version');
for (const version of [current, upgrade].filter(Boolean)) assert.match(version, /^\d+\.\d+\.\d+$/);
if (upgrade) execFileSync('dpkg', ['--compare-versions', upgrade, 'gt', current]);
const { chromium } = createRequire(new URL('./ai/package.json', import.meta.url))('playwright');
const home = await mkdtemp(join(tmpdir(), 'breezer-linux-'));
const profile = join(home, 'test-profile');
const adPath = '/pagead/js/adsbygoogle.js';
let adHits = 0;
const block = process.env.BREEZER_TEST_CACHE === '1' ? randomBytes(1024 * 1024) : null;
const server = createServer((request, response) => {
  if (request.url === adPath) adHits++;
  if (block && request.url.startsWith('/cache/')) {
    response.writeHead(200, { 'Cache-Control': 'public,max-age=3600', 'Content-Length': block.length });
    return response.end(block);
  }
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<!doctype html><title>Linux fixture</title><a href="/second">Browse</a>');
});

async function checkSandbox(cdp) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const renderers = processInfo.filter(p => p.type === 'renderer');
  assert.ok(renderers.length, 'No browser renderer was running');
  for (const renderer of renderers) {
    const status = await readFile('/proc/' + renderer.id + '/status', 'utf8');
    assert.match(status, /^Seccomp:\s+2$/m);
    assert.match(status, /^NoNewPrivs:\s+1$/m);
  }
}

async function checkFiltering(cdp, page, port) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find(t => t.url === 'chrome-extension://blockjmkbacgjkknlgpkjjiijinjdanf/background.html');
  assert.ok(target, 'Missing built-in blocker');
  const session = await cdp.attach(target.targetId);
  assert.equal(await cdp.evaluate(session, `(async () => {
    // Only the bundled startup body exports the blocker's modules.
    const start = await import(chrome.runtime.getURL('js/start.js'));
    const { default: blocker } = start.background ?? await import(chrome.runtime.getURL('js/background.js'));
    await blocker.isReadyPromise;
    return blocker.readyToFilter;
  })()`), true);
  const ad = 'http://pagead2.googlesyndication.com:' + port + adPath;
  const [request] = await Promise.all([
    page.waitForEvent('requestfailed', request => request.url() === ad),
    page.evaluate(url => new Promise(resolve => {
      const script = document.createElement('script');
      script.onload = script.onerror = () => resolve();
      script.src = url;
      document.body.append(script);
    }), ad),
  ]);
  assert.match(request.failure()?.errorText || '', /ERR_BLOCKED_BY_CLIENT/);
  assert.equal(adHits, 0);
}

async function checkWorkspace(page, version, seed, url) {
  await page.goto('chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/browser-setup.html');
  const result = await page.evaluate(async ({ seed, url }) => {
    const { WorkspaceStore, addEntry } = await import(chrome.runtime.getURL('workspace-store.js'));
    const { PLATFORM, HAS_APP_UPDATER } = await import(chrome.runtime.getURL('platform.js'));
    const workspace = new WorkspaceStore({ storage: chrome.storage });
    if (seed) await workspace.update(store => {
      addEntry(store, store.spaces[0].id, { id: 'linux-test', url, title: 'Linux fixture' });
    });
    const store = await workspace.readStore();
    return [chrome.runtime.getManifest().version, PLATFORM, HAS_APP_UPDATER,
      store.spaces[0].pinned.find(entry => entry.id === 'linux-test')?.url];
  }, { seed, url });
  assert.deepEqual(result, [version, 'linux', false, url]);
}

// First-run setup has the whole window until it is finished.
async function finishSetup(context) {
  const isSetup = page => page.url().endsWith('/first-run.html');
  const setup = context.pages().find(isSetup) || await context.waitForEvent('page', { predicate: isSetup });
  await setup.waitForLoadState();
  await setup.evaluate(async () => {
    const { saveSetup } = await import('./setup-state.js');
    await saveSetup(chrome.storage.local, { step: 'ready', completed: true, skipped: true });
  });
  await context.newPage();
  await setup.close();
}

async function launch(version, seed, stress = false) {
  const installed = execFileSync('dpkg-query', ['-W', '-f=${Status} ${Version} ${Architecture}', 'breezer'],
    { encoding: 'utf8' });
  assert.equal(installed, 'install ok installed ' + version + ' amd64');
  const port = server.address().port;
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: '/usr/bin/breezer', headless: false, chromiumSandbox: true,
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache') },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-sync', '--remote-debugging-port=0',
      '--no-proxy-server', '--lang=en-US',
      '--host-resolver-rules=MAP pagead2.googlesyndication.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  let cdp;
  try {
    const [debugPort, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
    cdp = await CDP.connect('ws://127.0.0.1:' + debugPort + path);
    if (seed) await finishSetup(context);
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.getByRole('link', { name: 'Browse' }).click();
    await page.waitForURL('**/second');
    assert.equal(await page.title(), 'Linux fixture');
    await checkFiltering(cdp, page, port);
    await checkSandbox(cdp);
    if (stress) {
      await page.evaluate(async () => {
        for (let i = 0; i < 640; i++) {
          const response = await fetch('/cache/' + i);
          if ((await response.arrayBuffer()).byteLength !== 1024 * 1024) throw Error('Incomplete cache load');
        }
      });
      await delay(3000);
    }
    await checkWorkspace(page, version, seed, page.url());
  } finally {
    cdp?.socket.close();
    await context.close();
  }
  if (stress) {
    const cache = join(profile, 'Default/Cache/Cache_Data');
    const bytes = Number(execFileSync('du', ['-sb', cache], { encoding: 'utf8' }).split(/\s+/)[0]);
    console.log('HTTP cache after 640 MiB loopback load, bytes', bytes);
    assert.ok(bytes > 1024 * 1024 && bytes <= 512 * 1024 * 1024, 'Review actual HTTP cache occupancy');
  }
  console.log('PASS', version, seed ? 'first launch' : 'restored pin', 'renderer seccomp, navigation and ad blocking');
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await mkdir(profile, { mode: 0o700 });
  await launch(current, true);
  await launch(current, false, Boolean(block && !upgrade));
  if (upgrade) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await prompt.question('Browser closed. Install and verify ' + upgrade + ' in this disposable VM, then press Enter. ');
    } finally {
      prompt.close();
    }
    await launch(upgrade, false);
    await launch(upgrade, false, Boolean(block));
  }
} finally {
  server.close();
  await rm(home, { recursive: true, force: true });
}
