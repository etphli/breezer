// Run each browser directly, with its own empty home and profile. macOS, Node 22+.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { CDP, compileWindowProbe, fixtureHtml, initializeBreezerProfile, until } from './benchmark_browsers.mjs';
import { sitePaintHandler } from './site_paint_fixtures.mjs';
import { pinnedPage, samplePinnedTabs } from './benchmark_pinned_tabs.mjs';

const clock = () => performance.timeOrigin + performance.now();
const run = promisify(execFile);
// macOS can finish a preferences write just after the app exits.
const removeTemporary = path => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

async function launch(app, home, probe, measure) {
  const portFile = join(home, 'profile', 'DevToolsActivePort');
  let port;
  const args = ['--no-first-run', '--no-default-browser-check', '--use-mock-keychain'];
  const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home };
  if (app.name === 'Ardia') {
    // Ardia needs an explicit port. Verify ownership before using CDP.
    const lease = createServer();
    lease.listen(0, '127.0.0.1');
    await once(lease, 'listening');
    port = lease.address().port;
    await new Promise(done => lease.close(done));
    args.push('--no-onboarding');
    env.ARDIA_DATA_DIR = join(home, 'data');
    env.ARDIA_BACKGROUND = '0';
    env.ARDIA_REMOTE_DEBUGGING_PORT = String(port);
  } else {
    await rm(portFile, { force: true });
    args.push('--user-data-dir=' + join(home, 'profile'), '--remote-debugging-port=0',
      '--window-size=1280,900', 'about:blank');
  }
  const start = performance.now();
  const child = spawn(app.path, args, { env, stdio: 'ignore' });
  await once(child, 'spawn');
  const exited = once(child, 'exit');
  let cdp;
  try {
    await run(probe, [String(child.pid)]);
    const windowMs = performance.now() - start;
    const endpoint = await until('DevTools', async () => {
      if (!port) {
        const [number, path] = (await readFile(portFile, 'utf8')).trim().split('\n');
        if (Number(number) > 0 && path?.startsWith('/devtools/browser/')) return 'ws://127.0.0.1:' + number + path;
        return;
      }
      const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(child.pid), '-iTCP:' + port, '-sTCP:LISTEN']);
      assert.ok(stdout.includes('127.0.0.1:' + port));
      const response = await fetch('http://127.0.0.1:' + port + '/json/version');
      const { webSocketDebuggerUrl } = await response.json();
      assert.ok(webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/browser/'));
      return webSocketDebuggerUrl;
    });
    cdp = await CDP.connect(endpoint);
    return await measure(cdp, windowMs);
  } finally {
    await cdp?.send('Browser.close', {}, undefined, 3000).catch(() => {});
    cdp?.socket.close();
    if (child.exitCode === null && !child.signalCode) {
      const timer = setTimeout(() => child.kill(), 5000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  }
}

const pageChecks = {
  cards: 'window.fixtureReady && document.querySelectorAll("article").length === 128',
  article: 'document.querySelectorAll("article p").length === 100',
  gallery: 'document.images.length === 12 && [...document.images].every(img => img.naturalWidth > 0)',
  table: 'document.querySelectorAll("tr").length === 1000',
  list: 'document.querySelectorAll("section").length === 500',
};

async function paint(cdp, session, url, start, kind = 'cards') {
  const timing = await until('visible fixture paint', () => cdp.evaluate(session, `(() => {
    if (location.href !== ${JSON.stringify(url)} || document.hidden ||
        document.readyState !== 'complete' || !(${pageChecks[kind]})) return;
    const entry = performance.getEntriesByName('first-contentful-paint')[0];
    if (entry) return [performance.timeOrigin, entry.startTime, performance.getEntriesByType('navigation')[0].loadEventEnd];
  })()`));
  const [origin, fcp, load] = timing;
  assert.ok(origin + fcp > start && load > 0);
  return { paintMs: origin + fcp - start, loadMs: origin + load - start };
}

async function sample(cdp, url, round) {
  const open = async path => {
    const start = clock();
    const { targetId } = await cdp.send('Target.createTarget', { url: url + path });
    const session = await cdp.attach(targetId);
    const timing = await paint(cdp, session, url + path, start);
    return { targetId, session, timing };
  };
  const first = await open('/anchor');
  const viewport = await cdp.evaluate(first.session, '[innerWidth, innerHeight, devicePixelRatio]');
  const events = [];
  for (let i = 0; i < 5; i++) {
    const page = await open('/open-' + i);
    const next = url + '/nav-' + i;
    const start = clock();
    await cdp.send('Page.navigate', { url: next }, page.session);
    const nav = await paint(cdp, page.session, next, start);
    await sleep(250);
    let switches = [];
    for (const target of [first, page]) {
      // Some embedders keep both CDP targets visible. This is not a tab switch.
      if (!await cdp.evaluate(target.session, 'document.hidden')) {
        switches = null;
        break;
      }
      await cdp.evaluate(target.session, `(() => {
        window.activated = new Promise(resolve => document.addEventListener('visibilitychange', () => {
          requestAnimationFrame(() => resolve(!document.hidden));
        }, {once:true}));
      })()`);
      const before = performance.now();
      await cdp.send('Target.activateTarget', { targetId: target.targetId });
      const activated = await cdp.evaluate(target.session, 'window.activated');
      const elapsed = performance.now() - before;
      const previous = target === page ? first : page;
      if (!activated || !await cdp.evaluate(previous.session, 'document.hidden')) {
        switches = null;
        break;
      }
      switches.push(elapsed);
      await sleep(250);
    }
    events.push({ open: page.timing, nav, switches });
    await cdp.send('Target.closeTarget', { targetId: page.targetId });
    await sleep(200);
  }
  const pages = { article: [], gallery: [], table: [], list: [] };
  const kinds = Object.keys(pages);
  for (let cycle = 0; cycle < 3; cycle++) {
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[(round + cycle + i) % kinds.length];
      const address = url + '/' + kind + '/' + cycle;
      const start = clock();
      await cdp.send('Page.navigate', { url: address }, first.session);
      pages[kind].push(await paint(cdp, first.session, address, start, kind));
      await sleep(125);
    }
  }
  const result = { viewport, events, pages };
  // Keep same-tab navigation repetitions separate from the first navigation
  // in a newly opened tab. Otherwise the larger sample would dominate it.
  if (repeats) {
    result.repeated = [];
    for (let i = 0; i < repeats; i++) {
      const address = url + '/repeat-' + i;
      const start = clock();
      await cdp.send('Page.navigate', { url: address }, first.session);
      result.repeated.push(await paint(cdp, first.session, address, start));
      await sleep(125);
    }
  }
  if (process.env.SPEEDOMETER_PORT) {
    const port = Number(process.env.SPEEDOMETER_PORT);
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
    const address = 'http://127.0.0.1:' + port + '/';
    await cdp.send('Page.navigate', { url: address }, first.session);
    await until('Speedometer ready', () => cdp.evaluate(first.session, `
      location.href === '${address}' && document.readyState === 'complete' &&
      !!window.benchmarkClient && !document.hidden && innerWidth >= 850 && innerHeight >= 650`));
    await sleep(2000);
    result.speedometer = await cdp.evaluate(first.session, `new Promise((resolve, reject) => {
      const client = window.benchmarkClient;
      const finish = client.didFinishLastIteration.bind(client);
      client.didFinishLastIteration = metrics => {
        finish(metrics);
        // Top-level suites have children and no parent. Keep their measured
        // times separate from the suite's own aggregate throughput score.
        const suites = Object.values(metrics).filter(m => !m.parent && m.children?.length);
        // Sum mean test times in each Speedometer 3.1 phase only after
        // scoring. The async interval includes forced layout.
        const phaseMs = Object.fromEntries(['Sync', 'Async'].map(phase => [
          phase, Object.values(metrics).filter(m => m.name.endsWith('/' + phase))
            .reduce((total, m) => total + m.mean, 0),
        ]));
        resolve({ ...metrics.Score, phaseMs, suiteMs: Object.fromEntries(suites.map(m => [m.name, m.mean])) });
      };
      client.handleError = error => reject(String(error));
      client.start();
    })`, 240000);
    assert.ok(result.speedometer.mean > 0 && result.speedometer.values.length === 10);
    const { phaseMs, suiteMs } = result.speedometer;
    const total = Object.values(suiteMs).reduce((sum, ms) => sum + ms, 0);
    assert.ok(phaseMs.Sync > 0 && phaseMs.Async > 0 && Math.abs(total - phaseMs.Sync - phaseMs.Async) < 0.001,
      'Speedometer phase times must account for the measured workloads');
  }
  return result;
}

function application(arg) {
  const [label, ...parts] = arg.split('=');
  assert.ok(label && parts.join('='), 'Expected label=/path/to/Browser.app');
  const contents = resolve(parts.join('='), 'Contents');
  const read = field => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print ' + field, join(contents, 'Info.plist')], {encoding:'utf8'}).trim();
  const name = read('CFBundleExecutable');
  assert.ok(['Ardia', 'Breezer', 'Microsoft Edge', 'Google Chrome for Testing'].includes(name));
  return { label, name, version: read('CFBundleShortVersionString'), path: join(contents, 'MacOS', name) };
}

assert.equal(process.platform, 'darwin', 'Requires macOS');
const pins = process.argv[2] === '--pinned-tabs';
const apps = process.argv.slice(pins ? 3 : 2).map(application);
assert.ok(apps.length, 'Supply label=/path/to/Browser.app for each browser');
assert.equal(new Set(apps.map(app => app.label)).size, apps.length, 'Use distinct browser labels');
const repeats = Number(process.env.NAVIGATION_REPEATS || 0);
assert.ok(Number.isSafeInteger(repeats) && repeats >= 0);
if (pins) {
  assert.ok(apps.every(app => app.name === 'Breezer'), 'Pinned tab comparison requires Breezer copies');
  assert.ok(!repeats && !process.env.SPEEDOMETER_PORT, 'Run pinned tab checks separately');
}
const rounds = Number(process.env.ROUNDS || apps.length);
const startRound = Number(process.env.START_ROUND || 0);
assert.ok(Number.isSafeInteger(startRound) && startRound >= 0);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
await mkdir('build', { recursive: true });
const serve = pins ? null : await sitePaintHandler();
const work = await mkdtemp(resolve('build', 'desktop-bench-'));
const html = fixtureHtml();
const server = createServer((req, res) => {
  if (serve?.(req, res)) return;
  res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(pins ? pinnedPage(req.url) : html);
});
try {
  const probe = await compileWindowProbe(work);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  for (let round = startRound; round < startRound + rounds; round++) {
    const offset = round % apps.length;
    for (const app of [...apps.slice(offset), ...apps.slice(0, offset)]) {
      const home = await mkdtemp(join(work, 'home-'));
      const { label, name, version } = app;
      console.error('Preparing', label, round);
      await launch(app, home, probe, async cdp => {
        await sleep(2000);
        if (name === 'Breezer') {
          const state = { actions: [], clickedWelcomeTargets: new Set() };
          await until('setup', async () => initializeBreezerProfile(cdp, (await cdp.send('Target.getTargets')).targetInfos, state));
        }
        await sleep(1000);
      });
      const result = await launch(app, home, probe, async (cdp, windowMs) => {
        const { product, jsVersion } = await cdp.send('Browser.getVersion');
        await sleep(3000);
        const measurements = pins ? await samplePinnedTabs(cdp, url) : await sample(cdp, url, round);
        const info = await cdp.send('SystemInfo.getInfo', {}, undefined, 3000).catch(() => null);
        return { label, name, version, product, jsVersion, round, windowMs, ...measurements,
          graphics: info?.gpu?.featureStatus ?? null };
      });
      console.log(JSON.stringify(result));
      await removeTemporary(home);
    }
  }
} finally {
  server.close();
  await removeTemporary(work);
}
