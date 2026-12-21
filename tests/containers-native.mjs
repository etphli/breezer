// Native acceptance needs a rebuilt Breezer executable. --fixture checks only
// the loopback oracle with separate disposable profiles on stock Chromium.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CDP, commonFlags } from '../script/benchmark_browsers.mjs';
import { chromium } from './ai/node_modules/playwright/index.mjs';

const bin = process.argv[2];
assert.ok(bin === '--fixture' || (bin && isAbsolute(bin)), 'Pass --fixture or an absolute candidate executable.');
const root = await mkdtemp(join(tmpdir(), 'breezer-containers-'));
const requests = [];
const flags = ['--disable-background-networking', '--disable-sync', '--use-mock-keychain',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
const server = createServer((req, res) => {
  if (!/^\/(regular|alpha|beta|move|blank|copy|restored|group-(?:[AR]|solo)|login-[ABR])$/.test(req.url)) {
    return res.writeHead(404).end();
  }
  const account = /(?:^|; )account=([ABR])(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '-';
  requests.push([req.url, account]);
  if (req.url.startsWith('/login-')) {
    res.setHeader('Set-Cookie', 'account=' + req.url.at(-1) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600');
  }
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>' + req.url + '</title><main>' + account + '</main>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

async function storage(write) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('container-test', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('login');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  if (write) {
    localStorage.account = sessionStorage.account = write;
    await new Promise((resolve, reject) => {
      const tx = db.transaction('login', 'readwrite');
      tx.objectStore('login').put(write, 'account');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  }
  const indexed = await new Promise((resolve, reject) => {
    const query = db.transaction('login').objectStore('login').get('account');
    query.onsuccess = () => resolve(query.result);
    query.onerror = () => reject(query.error);
  });
  db.close();
  return [document.querySelector('main').textContent, localStorage.account || '-',
    indexed || '-', sessionStorage.account || '-'];
}

async function checkOracle() {
  for (const account of ['A', 'B', 'A', 'B']) {
    const context = await chromium.launchPersistentContext(join(root, account), { args: flags, headless: true });
    try {
      const page = await context.newPage();
      const first = requests.length < 4;
      await page.goto(origin + '/blank');
      assert.deepEqual(await page.evaluate(storage), first ? ['-', '-', '-', '-'] : [account, account, account, '-']);
      if (first) {
        await page.goto(origin + '/login-' + account);
        assert.deepEqual(await page.evaluate(storage, account), ['-', account, account, account]);
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(requests, [['/blank', '-'], ['/login-A', '-'], ['/blank', '-'], ['/login-B', '-'],
    ['/blank', 'A'], ['/blank', 'B']]);
  console.log('PASS loopback fixture only, separate Chromium profiles', requests);
}

async function wait(check, description) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error('Timed out waiting for ' + description);
}

async function runCandidate(restore, check) {
  // Never reuse a previous process's remote debugging address.
  const portPath = join(root, 'DevToolsActivePort');
  await rm(portPath, { force: true });
  const app = spawn(bin, ['--user-data-dir=' + root, ...commonFlags, ...flags,
    ...(restore ? ['--restore-last-session'] : [])], { stdio: 'ignore' });
  const exited = once(app, 'exit');
  let cdp;
  try {
    const port = await wait(async () => (await readFile(portPath, 'utf8').catch(() => '')).trim(), 'candidate');
    cdp = await CDP.connect('ws://127.0.0.1:' + port.replace('\n', ''));
    const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
    const sidebar = await wait(async () => (await targets()).find(t => t.url.startsWith(
      'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/workspace.html#/sidebar?w=')), 'embedded sidebar');
    const session = await cdp.attach(sidebar.targetId);
    async function evaluate(fn, ...args) {
      const response = await cdp.send('Runtime.evaluate', {
        expression: '(' + fn + ')(...' + JSON.stringify(args) + ')',
        awaitPromise: true, returnByValue: true, userGesture: true,
      }, session);
      if (response.exceptionDetails) throw Error(JSON.stringify(response.exceptionDetails));
      return response.result.value;
    }
    const active = () => evaluate(async () => {
      const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
      return tab;
    });
    const at = async path => wait(async () => {
      const tab = await active();
      if (tab.status === 'complete' && tab.url === path) return tab;
    }, path);
    async function visit(path) {
      await evaluate(url => chrome.tabs.update({ url }), origin + path);
      return at(origin + path);
    }
    async function inspect(path, expected, write) {
      await at(origin + path);
      const pages = (await targets()).filter(t => t.type === 'page' && t.url === origin + path);
      assert.equal(pages.length, 1, 'unique active test page ' + path);
      const target = await cdp.attach(pages[0].targetId);
      try {
        const values = await cdp.evaluate(target, '(' + storage + ')(' + JSON.stringify(write) + ')');
        assert.deepEqual(values, expected, path);
      } finally {
        await cdp.send('Target.detachFromTarget', { sessionId: target });
      }
    }
    async function open(id, action = 'blank') {
      const info = await evaluate(() => chrome.breezerPrivate.getTabContainer());
      await evaluate((id, action, info) => new Promise((resolve, reject) => {
        chrome.breezerPrivate.openTabContainer(id, action, info.tabId, info.documentId, action === 'blank' ? '' : info.url,
          () => chrome.runtime.lastError ? reject(Error(chrome.runtime.lastError.message)) : resolve(true));
      }), id, action, info);
      const tab = await at(action === 'blank' ? 'about:blank' : info.url);
      assert.notEqual(tab.id, info.tabId);
      assert.equal((await evaluate(() => chrome.breezerPrivate.getTabContainer())).containerId, id);
      if (action === 'move') await wait(() => evaluate(async id =>
        !(await chrome.tabs.query({})).some(t => t.id === id), info.tabId), 'original tab close');
    }
    await wait(() => evaluate(() => !!document.querySelector('#tab-containers:not([hidden])')), 'container controls');
    await check({ visit, inspect, open, evaluate, at });
    await delay(2200);
  } finally {
    if (cdp) {
      await cdp.send('Browser.close').catch(() => app.kill());
      cdp.socket.close();
    } else app.kill();
    const timer = setTimeout(() => app.kill('SIGKILL'), 12000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

async function acceptance() {
  const a = crypto.randomUUID(), b = crypto.randomUUID();
  await mkdir(join(root, 'Default'));
  await writeFile(join(root, 'Default/Preferences'), JSON.stringify({
    helium: { browser: { zen_mode_sidebar_pinned: true } },
  }));
  await runCandidate(false, async ({ visit, inspect, open, evaluate, at }) => {
    await evaluate((a, b) => chrome.storage.local.set({ 'breezer.tab-containers.v1': [
      { name: 'Alpha', color: 'Mint', id: a }, { name: 'Beta', color: 'Dusk', id: b },
    ] }), a, b);
    for (const [id, account, path] of [['', 'R', '/regular'], [a, 'A', '/alpha'], [b, 'B', '/beta']]) {
      await open(id);
      await visit('/login-' + account);
      await inspect('/login-' + account, ['-', '-', '-', '-']);
      await inspect('/login-' + account, ['-', account, account, account], account);
      await visit(path);
      await inspect(path, [account, account, account, account]);
    }
    await open(a);
    await visit('/blank');
    await inspect('/blank', ['A', 'A', 'A', '-']);
    await evaluate(() => chrome.tabs.update({ url: 'about:blank' }));
    await at('about:blank');
    assert.equal((await evaluate(() => chrome.breezerPrivate.getTabContainer())).containerId, a);
    await visit('/move');
    await inspect('/move', ['A', 'A', 'A', '-']);
    await open(b, 'move');
    await inspect('/move', ['B', 'B', 'B', '-']);
    await open(a, 'copy');
    await visit('/copy');
    await inspect('/copy', ['A', 'A', 'A', '-']);
    const closed = await evaluate(async () => {
      const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
      await chrome.tabs.remove(tab.id);
      return tab.url;
    });
    assert.equal(closed, origin + '/copy');
    const sessionId = await wait(() => evaluate(async url =>
      (await chrome.sessions.getRecentlyClosed()).find(entry => entry.tab?.url === url)?.tab.sessionId,
    closed), 'container tab in Recently closed');
    await evaluate(id => chrome.sessions.restore(id), sessionId);
    await inspect('/copy', ['A', 'A', 'A', '-']);
    assert.deepEqual(requests.filter(([url]) => url === '/copy').map(r => r[1]), ['A', 'A']);
    assert.equal((await evaluate(() => chrome.breezerPrivate.getTabContainer())).containerId, a);
    assert.deepEqual(requests.filter(([url]) => url === '/move').map(r => r[1]), ['A', 'B', 'A']);
    for (const [path, account] of [['/login-A', '-'], ['/login-B', '-'], ['/blank', 'A']]) {
      assert.equal(requests.find(r => r[0] === path)?.[1], account);
    }
    // A regular member comes first, so it too must bypass URL-only group restore.
    await open('');
    const regular = await visit('/group-R');
    await open(a);
    const named = await visit('/group-A');
    const solo = await evaluate(async (first, second, url) => {
      const win = await chrome.windows.create({ tabId: first });
      await chrome.tabs.move(second, { windowId: win.id, index: -1 });
      const third = await chrome.tabs.create({ windowId: win.id, url });
      const group = await chrome.tabs.group({ tabIds: [first, second, third.id], createProperties: { windowId: win.id } });
      await chrome.tabGroups.update(group, { title: 'Synthetic mixed group' });
      return third;
    }, regular.id, named.id, origin + '/group-solo');
    await wait(() => evaluate(async id => (await chrome.tabs.get(id)).status === 'complete', solo.id),
      'regular member before closing');
    await evaluate(id => chrome.tabs.remove(id), solo.id);
    const soloSession = await wait(() => evaluate(async url =>
      (await chrome.sessions.getRecentlyClosed()).find(entry => entry.tab?.url === url)?.tab.sessionId,
    origin + '/group-solo'), 'regular member in Recently closed');
    await evaluate(id => chrome.windows.remove(id), solo.windowId);
    const windowSession = await wait(() => evaluate(async url =>
      (await chrome.sessions.getRecentlyClosed()).find(entry =>
        entry.window?.tabs?.some(tab => tab.url === url))?.window.sessionId,
    named.url), 'mixed group window in Recently closed');
    // The standalone record cannot tell us which logins its siblings used.
    await evaluate(id => chrome.sessions.restore(id), soloSession);
    await wait(() => requests.filter(r => r[0] === '/group-solo').length >= 2, 'standalone restore');
    assert.deepEqual(await evaluate(async urls => (await chrome.tabs.query({}))
      .filter(t => urls.includes(t.url) || urls.includes(t.pendingUrl)).map(t => t.url),
    [regular.url, named.url]), [], 'restoring one tab must leave its closed siblings alone');
    assert.deepEqual(requests.filter(r => r[0] === '/group-solo').map(r => r[1]), ['R', 'R']);
    const restored = await evaluate(async id => (await chrome.sessions.restore(id)).window.id, windowSession);
    for (const [url, account] of [['/group-R', 'R'], ['/group-A', 'A']]) {
      const tab = await wait(() => evaluate(async (windowId, url) =>
        (await chrome.tabs.query({ windowId })).find(t => t.url === url || t.pendingUrl === url),
      restored, origin + url), 'restored member ' + url);
      await evaluate(id => chrome.tabs.update(id, { active: true }), tab.id);
      await wait(() => requests.filter(r => r[0] === url).length >= 2, 'second request for ' + url);
      assert.deepEqual(requests.filter(r => r[0] === url).map(r => r[1]), [account, account]);
    }
    await evaluate(async (id, original) => {
      await chrome.windows.remove(id);
      await chrome.windows.update(original, { focused: true });
    }, restored, regular.windowId);
    await open(b);
    console.log('PASS same-window first requests, blank, move, copy, reopen and mixed group', requests);
  });
  requests.length = 0;
  await runCandidate(true, async ({ visit, inspect, evaluate, at }) => {
    const tabs = await evaluate(() => chrome.tabs.query({ currentWindow: true }));
    for (const [path, account, id] of [['/alpha', 'A', a], ['/beta', 'B', b], ['/regular', 'R', ''], ['about:blank', 'B', b]]) {
      const url = path.startsWith('/') ? origin + path : path;
      const match = tabs.find(t => t.url === url);
      assert.ok(match, 'restored ' + path);
      await evaluate(id => chrome.tabs.update(id, { active: true }), match.id);
      await at(url);
      assert.equal((await evaluate(() => chrome.breezerPrivate.getTabContainer())).containerId, id);
      const blank = path === 'about:blank';
      if (blank) await visit('/restored');
      const check = blank ? '/restored' : path;
      await inspect(check, [account, account, account, blank ? '-' : account]);
      assert.equal(requests.find(r => r[0] === check)?.[1], account);
    }
    console.log('PASS restored first requests and independent persistent stores', requests);
  });
}

try {
  if (bin === '--fixture') await checkOracle();
  else await acceptance();
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
