import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { CDP } from '../../script/benchmark_browsers.mjs';

const [executablePath, mode] = process.argv.slice(2);
assert.ok(executablePath, 'Pass the path to the compiled Breezer executable.');
assert.ok(mode === undefined || mode === '--blocker-timings', 'Optional mode: --blocker-timings');
const blockerURL = 'chrome-extension://blockjmkbacgjkknlgpkjjiijinjdanf/background.html';
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<!doctype html><title>Startup</title><p>Ready</p>');
});

async function readBlockerTimings(profile) {
  const [port, endpoint] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  const cdp = await CDP.connect(`ws://127.0.0.1:${port}${endpoint}`);
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const blocker = targetInfos.find(target => target.type === 'background_page' && target.url === blockerURL);
    assert.ok(blocker, 'Missing built-in blocker');
    const session = await cdp.attach(blocker.targetId);
    const report = await cdp.evaluate(session, `(async () => {
      const { background: { default: blocker }, binaryAdmission: admission,
        net: { default: net }, context: { FilteringContext } } = await import(chrome.runtime.getURL('js/start.js'));
      await blocker.isReadyPromise;
      const decision = url => net.matchRequest(new FilteringContext()
        .setURL(url).setType('script').setDocOriginFromURL('https://publisher.breezer-page.invalid/').setMethod('GET'));
      const { phase, success, usedPrewarm, durationsMs, totalMs } = admission.lastBundledAttempt;
      return {
        phase, success, usedPrewarm, durationsMs, totalMs,
        ready: blocker.readyToFilter,
        readyAfter: blocker.supportStats.allReadyAfter,
        prewarm: globalThis.__breezerImagePrewarm?.inspect(),
        filtering: {
          filterCount: net.getFilterCount(),
          analytics: decision('https://www.google-analytics.com/analytics.js'),
          adScript: decision('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'),
          firstParty: decision('https://publisher.breezer-page.invalid/main.js'),
        },
      };
    })()`, 10_000);
    assert.equal(report.ready, true, 'Blocker did not finish loading');
    assert.ok(report.filtering.filterCount > 0, 'Network filtering engine is empty');
    assert.equal(report.filtering.analytics, 1);
    assert.equal(report.filtering.adScript, 1);
    assert.equal(report.filtering.firstParty, 0);
    return report;
  } finally {
    cdp.socket.close();
  }
}

async function measure(profile, launch) {
  // HeadlessChrome changes the built-in blocker's first-install restart path.
  const launchStart = performance.now();
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
      ...(mode ? ['--remote-debugging-port=0'] : [])],
  });
  const start = performance.now();
  const contextReadyMs = Math.round(start - launchStart);
  const commits = [];
  const expected = [];
  const samples = [];
  try {
    const page = await context.newPage();
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) commits.push(frame.url());
    });
    for (let i = 0; i < 24; i++) {
      await delay(75);
      const url = `http://127.0.0.1:${server.address().port}/${launch}/${i}`;
      expected.push(url);
      const before = performance.now();
      const response = await page.goto(url, { timeout: 15_000 });
      const elapsed = performance.now() - before;
      assert.equal(response?.status(), 200);
      assert.equal(page.url(), url);
      const requestStart = await page.evaluate(() => performance.getEntriesByType('navigation')[0].requestStart);
      samples.push({ atMs: Math.round(before - start), gotoMs: Math.round(elapsed), requestStartMs: Math.round(requestStart) });
    }
    const session = await context.newCDPSession(page);
    const { targetInfos } = await session.send('Target.getTargets');
    assert.ok(targetInfos.some(t => t.type === 'background_page' && t.url === blockerURL), 'Missing built-in blocker');
    const userAgent = await page.evaluate(() => navigator.userAgent);
    assert.match(userAgent, / Chrome\//);
    assert.deepEqual(commits, expected);
    // Read startup diagnostics after all measured navigations have finished.
    const blockerTimings = mode ? await readBlockerTimings(profile) : undefined;
    console.log(JSON.stringify({ launch, contextReadyMs, userAgent, samples, blockerTimings }));
  } catch (error) {
    console.error(JSON.stringify({ launch, contextReadyMs, samples, commits, lastRequested: expected.at(-1) }));
    throw error;
  } finally {
    await context.close();
  }
}

await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
try {
  for (let trial = 1; trial <= 4; trial++) {
    const profile = await mkdtemp(join(tmpdir(), 'breezer-navigation-'));
    try {
      await measure(profile, `fresh-${trial}`);
      await measure(profile, `reused-${trial}`);
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
} finally {
  server.close();
}
