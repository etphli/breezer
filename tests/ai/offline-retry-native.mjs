// Usage: node tests/ai/offline-retry-native.mjs /path/to/Breezer.app /path/to/evidence
import { playFieldGuide } from './offline-game.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './node_modules/playwright/index.mjs';

const [app, evidence] = process.argv.slice(2);
assert.ok(app?.endsWith('/Breezer.app') && evidence, 'Pass a Breezer app and a new evidence directory');
await mkdir(evidence);
const profile = await mkdtemp(join(tmpdir(), 'breezer-offline-retry-'));
const requests = [];
let pendingResponse;
const pending = Promise.withResolvers();
const server = createServer((request, response) => {
  requests.push([request.method, request.url]);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/pending') {
    pendingResponse = response;
    pending.resolve();
    return;
  }
  if (request.url === '/form') {
    response.end('<form action="/submitted"><button formmethod="post">Post</button><button>Get</button></form>');
    return;
  }
  response.end(`<h1>Loaded ${request.url}</h1>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = path => `http://127.0.0.1:${server.address().port}${path}`;
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: join(app, 'Contents/MacOS/Breezer'),
    args: ['--disable-background-networking', '--no-first-run', '--use-mock-keychain'],
    viewport: { width: 900, height: 720 },
  });
  const page = await context.newPage();
  const retry = page.getByRole('button', { name: 'Reload when you’re back online' });
  const offlineError = page.locator('#main-frame-error .error-code');
  const hits = path => requests.filter(([, target]) => target === path);
  async function failOffline(path) {
    await context.setOffline(true);
    await assert.rejects(page.goto(url(path)), /ERR_INTERNET_DISCONNECTED/);
    await offlineError.waitFor();
    assert.equal(await offlineError.textContent(), 'ERR_INTERNET_DISCONNECTED');
    assert.deepEqual(hits(path), []);
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await failOffline('/retry?test=offline');
  assert.equal(await retry.isVisible(), true);
  await page.screenshot({ path: join(evidence, 'offline-retry.png') });
  await playFieldGuide(page);
  await page.screenshot({ path: join(evidence, 'offline-replay-dark.png'), fullPage: true });
  await context.setOffline(false);
  assert.deepEqual(hits('/retry?test=offline'), []);
  await retry.click();
  await page.getByRole('heading', { name: 'Loaded /retry?test=offline' }).waitFor();
  assert.equal(await retry.count(), 0);
  assert.deepEqual(hits('/retry?test=offline'), [['GET', '/retry?test=offline']]);
  console.log('PASS: real offline error, reconnect, and one click reloaded the exact URL with one GET');

  await failOffline('/stale');
  await retry.waitFor();
  const button = await retry.boundingBox();
  assert.ok(button, 'The stale click starts on a visible retry button');
  await context.setOffline(false);
  const next = page.goto(url('/pending'));
  await Promise.race([pending.promise, next]);
  // The old error document is still visible while the next response is held.
  // Click twice to exercise the browser's guard while the old controller lives.
  const x = button.x + button.width / 2;
  const y = button.y + button.height / 2;
  await page.mouse.click(x, y);
  await page.mouse.click(x, y);
  pendingResponse.end('<h1>New navigation</h1>');
  await next;
  await page.getByRole('heading', { name: 'New navigation' }).waitFor();
  assert.deepEqual(hits('/stale'), []);
  assert.equal(await retry.count(), 0);
  console.log('PASS: stale click during a pending navigation did not retry or cancel the newer page');

  await failOffline('/stopped');
  await retry.waitFor();
  await context.setOffline(false);
  const started = page.waitForRequest(url('/pending'));
  const stopped = assert.rejects(page.goto(url('/pending')), /ERR_ABORTED/);
  await started;
  const client = await context.newCDPSession(page);
  await client.send('Page.stopLoading');
  await stopped;
  await retry.click();
  await page.getByRole('heading', { name: 'Loaded /stopped' }).waitFor();
  assert.deepEqual(hits('/stopped'), [['GET', '/stopped']]);
  console.log('PASS: stopping the newer navigation left the original retry usable');

  for (const method of ['Post', 'Get']) {
    await page.goto(url('/form'));
    await context.setOffline(true);
    const failed = page.waitForEvent('requestfailed', {
      predicate: request => new URL(request.url()).pathname === '/submitted' &&
        request.method() === method.toUpperCase(),
    });
    await page.getByRole('button', { name: method }).click();
    assert.match((await failed).failure().errorText, /ERR_INTERNET_DISCONNECTED/);
    await offlineError.waitFor();
    assert.equal(await retry.count(), 0);
    assert.equal(await page.locator('#field-guide').count(), 0);
    await context.setOffline(false);
  }
  assert.deepEqual(requests.filter(([, path]) => new URL(path, url('/')).pathname === '/submitted'), []);
  console.log('PASS: offline POST and GET form submissions had no retry action');

  await page.goto(url('/before-view-source'));
  await context.setOffline(true);
  await assert.rejects(page.goto('view-source:' + url('/view-source')), /ERR_INTERNET_DISCONNECTED/);
  await offlineError.waitFor();
  assert.equal(await offlineError.textContent(), 'ERR_INTERNET_DISCONNECTED');
  assert.equal(await retry.count(), 0);
  assert.deepEqual(hits('/view-source'), []);
  console.log('PASS: an offline view-source navigation had no retry action');

  await failOffline('/closed');
  await retry.waitFor();
  await page.close();
  await context.setOffline(false);
  assert.deepEqual(hits('/closed'), []);
  console.log('PASS: closed error tab made no retry request');
} finally {
  pendingResponse?.end();
  await context?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
