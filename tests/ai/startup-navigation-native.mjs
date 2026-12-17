import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const [executablePath] = process.argv.slice(2);
assert.ok(executablePath, 'Pass the path to the compiled Breezer executable.');
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<!doctype html><title>Startup</title><p>Ready</p>');
});

async function measure(profile, launch) {
  // HeadlessChrome changes the built-in blocker's first-install restart path.
  const launchStart = performance.now();
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--use-mock-keychain', '--no-first-run', '--no-default-browser-check'],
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
    assert.ok(targetInfos.some(t => t.type === 'background_page' &&
      t.url === 'chrome-extension://blockjmkbacgjkknlgpkjjiijinjdanf/background.html'), 'Missing built-in blocker');
    const userAgent = await page.evaluate(() => navigator.userAgent);
    assert.match(userAgent, / Chrome\//);
    assert.deepEqual(commits, expected);
    console.log(JSON.stringify({ launch, contextReadyMs, userAgent, samples }));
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
