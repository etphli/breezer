import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from '../../tests/ai/node_modules/playwright/index.mjs';
import { dashboardPage } from '../lib/dashboard-page.js';
import { aggregateUsage } from '../lib/metrics.js';

test('homepage, privacy, dashboard, responsive layout, errors, and the actual usage switch', { timeout: 60_000 }, async () => {
  const root = resolve(new URL('../../', import.meta.url).pathname);
  const evidence = process.env.BREEZER_SITE_EVIDENCE || '/tmp/breezer-site-evidence';
  await mkdir(evidence, { recursive: true });
  let fail = false;
  const fixture = { ...aggregateUsage([]), downloads: 14, releases: [{ version: 'v1.1.5', downloads: 4 }], updatedAt: new Date().toISOString() };
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/dashboard') { res.setHeader('Content-Type', 'text/html'); res.end(dashboardPage); return; }
      if (path === '/api/metrics') { res.setHeader('Content-Type', 'application/json'); res.statusCode = fail ? 503 : 200; res.end(JSON.stringify(fail ? { error: 'Unavailable' } : fixture)); return; }
      if (path === '/settings-test') {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><html><head><title>Usage settings fixture</title><link rel="stylesheet" href="/extension/workspace.css"></head><body><main id="settings"><div id="usage-settings"></div></main><script type="module">import {mountUsageSettings} from '/extension/usage-settings.js'; window.saved={};window.api={storage:{local:{get:async k=>({[k]:saved[k]}),set:async v=>Object.assign(saved,v)}}};await mountUsageSettings({api,container:document.getElementById('usage-settings')});</script></body></html>`); return;
      }
      const pages = { '/': 'index.html', '/privacy-policy': 'privacy-policy/index.html', '/download': 'download/index.html' };
      const relative = path.startsWith('/extension/') ? `features/ai/extension/${path.slice(11)}` : `site/${pages[path] ?? path.slice(1)}`;
      const file = resolve(root, relative);
      if (!file.startsWith(root + '/')) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream');
      res.end(await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = process.env.BREEZER_TEST_BROWSER || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  let browser;
  const viewport = { width: 1440, height: 1050 };
  const errors = [];
  const apiURL = 'https://api.github.com/repos/etphli/breezer/releases/latest';
  const version = '1.3.99';
  const tag = `v${version}`;
  const filename = `Breezer-${tag}-arm64.dmg`;
  const sha = 'b'.repeat(64);

  async function openHome() {
    const page = await browser.newPage({ viewport });
    await page.addInitScript(() => {
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args) {
        if (this.canvas.classList.contains('wind')) {
          window.windPaints = (window.windPaints || 0) + 1;
          window.windChannels = this.strokeStyle.match(/^rgba?\(\s*\d+,\s*\d+,\s*\d+/)?.[0];
        }
        return stroke.apply(this, args);
      };
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https:\/\/api\.github\.com\/repos\/etphli\/breezer\/releases\?/, route => route.fulfill({ json: [] }));
    let requests = 0;
    await page.route(apiURL, route => {
      requests++;
      return route.fulfill({ json: { tag_name: tag, assets: [
        { name: filename, state: 'uploaded', size: 2026, digest: `sha256:${sha}` },
        { name: `${filename}.sha256`, state: 'uploaded', size: 91 },
      ] } });
    });
    await page.goto(origin);
    await page.waitForFunction(version => document.querySelector('[data-mac-version]').textContent === version, version);
    assert.equal(await page.title(), 'Breezer: a calmer browser');
    assert.match(await page.locator('main .release').first().textContent(), new RegExp(`Breezer ${version.replaceAll('.', '\\.')} for Mac`));
    assert.equal(await page.locator('video, a[href="#videos"]').count(), 0);
    assert.equal((await page.request.get(`${origin}/videos/breezer-01-blink.mp4`)).status(), 404);
    const demo = page.getByRole('region', { name: 'Live Breezer demo' });
    await demo.locator('.nt-clock').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => !document.querySelector('.intro') && window.windPaints > 0);
    return { page, demo, requests: () => requests };
  }

  async function checkDemo() {
    const { page, demo } = await openHome();
    const clickDemo = name => demo.getByRole('button', { name, exact: true }).click();
    const paints = await page.evaluate(() => window.windPaints);
    await page.waitForFunction(count => window.windPaints > count, paints);
    await page.locator('.finale-icon img').evaluate(img => {
      img.loading = 'eager';
      return img.decode();
    });
    await page.screenshot({ path: `${evidence}/home-desktop.png` });
    await page.locator('#try-demo').click();
    const panes = demo.locator('.bz-pane');
    const blocked = demo.locator('.bz-side .bz-shield');
    await clickDemo('Compare two tabs');
    assert.deepEqual(await panes.locator('h3').allInnerTexts(), ['Tram 28: a slow loop through Lisbon', 'Alfama on foot']);
    await clickDemo('Split view');
    assert.equal(await panes.count(), 1);
    await clickDemo('New tab');
    const search = demo.getByRole('textbox', { name: 'Search the web or ask Breezer' });
    await search.fill('ferry');
    await search.press('Enter');
    assert.match(await panes.locator('h3').first().innerText(), /slow ferry is back/);
    await clickDemo('New tab');
    await search.fill('<i id="typed">kites</i>');
    await search.press('Enter');
    assert.equal(await panes.locator('h3').innerText(), 'Results for “<i id="typed">kites</i>”');
    assert.equal(await demo.locator('#typed').count(), 0);
    await clickDemo('Summarize a page');
    await demo.locator('.ai-reply').getByText(/The full loop takes about forty minutes\.$/).waitFor();
    await clickDemo('Close assistant');
    await clickDemo('Studio');
    assert.equal(await panes.locator('h3').innerText(), 'Client brief: a warmer mark');
    await clickDemo('Split view');
    assert.equal(await panes.count(), 2);
    await blocked.click();
    assert.deepEqual(await panes.locator('h3').allInnerTexts(), ['The slow ferry is back, and nobody is in a hurry']);
    await blocked.click();
    await clickDemo('New tab');
    await search.fill('lisbon');
    await search.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await panes.locator('h3').innerText(), 'Alfama on foot');
    await clickDemo('New tab');
    await search.fill('flight');
    await search.press('Enter');
    assert.equal(await demo.locator('.bz-tab[data-active] .bz-row').innerText(), await panes.locator('h3').innerText());
    await clickDemo('Change the look');
    await clickDemo('Amber');
    await clickDemo('Dark');
    assert.equal(await demo.locator('.bz').getAttribute('data-scheme'), 'dark');
    await clickDemo('New tab');
    assert.match(await demo.locator('.nt').getAttribute('style'), /amber/);
    await clickDemo('See what gets blocked');
    await demo.locator('.ad-top b').waitFor();
    await demo.locator('.news[data-blocked="true"]').waitFor();
    assert.equal(await demo.locator('.ad-top b').isVisible(), false);
    assert.match(await blocked.innerText(), /23/);
    await blocked.click();
    assert.equal(await demo.locator('.ad-top b').isVisible(), true);
    await blocked.click();
    await demo.locator('.news[data-blocked="true"]').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    const inDrawer = () => page.evaluate(() => Boolean(document.activeElement.closest('.bz-side')));
    await demo.locator('.bz-side').waitFor({ state: 'hidden' });
    await clickDemo('Tabs');
    assert.equal(await inDrawer(), true);
    await clickDemo('Mail');
    await demo.locator('.bz-side').waitFor({ state: 'hidden' });
    await clickDemo('Tabs');
    assert.equal(await inDrawer(), true);
    await demo.screenshot({ path: `${evidence}/demo-mobile.png` });
    await clickDemo('New tab');
    await demo.locator('.nt-clock').waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const height of [667, 722, 864]) {
      await page.setViewportSize({ width: 390, height });
      for (const [guide, part] of [['Summarize a page', '.ai-reply p'], ['Compare two tabs', '.bz-pane:last-child h3']]) {
        await clickDemo(guide);
        if (part.startsWith('.ai')) await demo.locator(part).getByText(/forty minutes\.$/).waitFor();
        const bounds = await demo.locator(part).boundingBox();
        assert.ok(bounds.y >= 96 && bounds.y + bounds.height <= height, `${guide} at 390×${height}: ${JSON.stringify(bounds)}`);
      }
    }
    await page.close();
  }

  async function checkPages() {
    const { page, demo, requests } = await openHome();
    const agent = page.locator('#agent-cli');
    await page.getByRole('link', { name: 'Agent CLI', exact: true }).click();
    await agent.locator('#agent-title.in').waitFor();
    assert.deepEqual(await agent.locator('strong').allTextContents(),
      ['51,071', '53,499', '66,614', '85,105', '130,358']);
    await agent.screenshot({ animations: 'disabled', path: `${evidence}/agent-cli.png` });
    await agent.locator('summary').click();
    assert.equal(await agent.getByText('All 171 measurements').isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await agent.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await agent.locator('summary').click();
    await page.setViewportSize({ width: 1440, height: 1050 });
    const bench = page.locator('#benchmarks');
    const charts = bench.locator('#workloads figure');
    assert.equal(await charts.count(), 4);
    assert.equal(await bench.locator('#workloads').isVisible(), true);
    assert.deepEqual(await bench.getByRole('button').allTextContents(),
      ['Chrome & Edge', 'Breezer vs Chrome', 'Release gains']);
    const report = await readFile(resolve(root, 'docs/site-paint.md'), 'utf8');
    const rows = report.split('\n').filter(line => /^\| [1-3] \| .* \| (article|gallery|table|list) \|/.test(line));
    assert.equal(rows.length, 36);
    for (const [index, key] of ['article', 'gallery', 'table', 'list'].entries()) {
      const medians = ['Breezer', 'Google Chrome', 'Microsoft Edge'].map(browser => {
        const values = rows.filter(line => line.includes(`| ${browser} | ${key} |`))
          .flatMap(line => line.split('|')[4].split(',').map(Number)).sort((a, b) => a - b);
        assert.equal(values.length, 15);
        return values[7];
      });
      const chart = charts.nth(index);
      assert.deepEqual(await chart.locator('strong').allTextContents(), medians.map(t => t.toFixed(1) + ' ms'));
      assert.equal(await chart.locator('.actual strong').innerText(), Math.min(...medians).toFixed(1) + ' ms');
    }
    const comparison = bench.getByRole('combobox');
    for (const reference of [2, 1]) {
      await comparison.selectOption(String(reference));
      for (const chart of await charts.all()) {
        assert.equal(await chart.locator('small').innerText(), reference === 1 ? 'Breezer vs Chrome' : 'Breezer vs Edge');
        const times = (await chart.locator('strong').allTextContents()).map(parseFloat);
        const delta = Math.round(Math.abs(times[0] - times[reference]) / times[reference] * 100);
        const direction = times[0] < times[reference] ? 'less' : 'more';
        assert.equal(await chart.locator('b').innerText(), delta ? `${delta}% ${direction} time` : 'Within 1%');
      }
    }
    await bench.scrollIntoViewIfNeeded();
    await bench.locator('#timing-title.in').waitFor();
    await bench.screenshot({ animations: 'disabled', path: `${evidence}/workloads.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await bench.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.setViewportSize({ width: 1440, height: 1050 });
    await bench.getByRole('button', { name: 'Breezer vs Chrome' }).click();
    assert.equal(await bench.locator('#workloads').isVisible(), false);
    assert.equal(await bench.locator('#paired').isVisible(), true);
    assert.deepEqual(await bench.locator('#paired strong').allTextContents(),
      ['108.5 ms', '229.9 ms', '151.0 ms', '269.2 ms', '145.8 ms', '592.6 ms', '166.0 ms', '382.8 ms']);
    assert.deepEqual(await bench.locator('#paired b').allTextContents(),
      ['53% less time', '44% less time', '75% less time', '57% less time']);
    await bench.scrollIntoViewIfNeeded();
    await bench.locator('#timing-title.in').waitFor();
    await bench.screenshot({ animations: 'disabled', path: `${evidence}/benchmarks.png` });
    await bench.getByRole('button', { name: 'Release gains' }).click();
    assert.equal(await bench.locator('#releases').isVisible(), true);
    assert.deepEqual(await bench.locator('#releases b').allTextContents(),
      ['83% less time', '37% less time', '45% less time', '43% less time', '67% less time', '51% fewer bytes']);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await bench.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await bench.screenshot({ animations: 'disabled', path: `${evidence}/release-gains-mobile.png` });
    await page.setViewportSize({ width: 1440, height: 1050 });
    await bench.getByRole('button', { name: 'Chrome & Edge' }).click();
    assert.equal(await bench.locator('#workloads').isVisible(), true);
    const tour = page.getByRole('region', { name: 'Look around Breezer' });
    await tour.getByRole('button', { name: 'Product tour' }).click();
    assert.equal(await demo.isVisible(), false);
    const screenshots = tour.locator('.app-view').getByRole('img');
    assert.equal(await screenshots.count(), 1);
    assert.match(await screenshots.first().getAttribute('alt'), /New Tab/);
    await tour.getByRole('button', { name: 'Setup', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-view-img="welcome"].on')?.naturalWidth > 0);
    assert.match(await screenshots.first().getAttribute('alt'), /Breezer setup/);
    if (process.env.BREEZER_SITE_EVIDENCE) {
      await tour.screenshot({ path: `${evidence}/welcome.png`, animations: 'disabled' });
    }
    await tour.getByRole('button', { name: 'Settings', exact: true }).click();
    assert.equal(await screenshots.count(), 1);
    assert.match(await screenshots.first().getAttribute('alt'), /Breezer Settings/);
    const assistant = tour.getByRole('img', { name: /The Breezer assistant answering/ });
    assert.equal(await assistant.count(), 0);
    await tour.getByRole('button', { name: 'Assistant', exact: true }).click();
    assert.equal(await assistant.count(), 1);
    await tour.getByRole('button', { name: 'Assistant', exact: true }).click();
    assert.equal(await assistant.count(), 0);
    await page.waitForFunction(() => Boolean(window.windChannels));
    const originalWind = await page.evaluate(() => window.windChannels);
    await page.getByRole('radio', { name: 'Tide' }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Tide"]').getAttribute('aria-checked') === 'true');
    await page.waitForFunction(original => window.windChannels && window.windChannels !== original, originalWind);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: `${evidence}/home-mobile.png` });
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(`${origin}/download`);
    await page.waitForFunction(version => document.querySelector('[data-mac-version]').textContent === version, version);
    assert.equal(await page.locator('.release').innerText(), `Version ${version}`);
    assert.equal(await page.getByRole('link', { name: 'Download Breezer', exact: true }).getAttribute('href'),
      `https://github.com/etphli/breezer/releases/download/${tag}/Breezer-${tag}-arm64.dmg`);
    assert.equal(await page.getByRole('link', { name: 'Release notes', exact: true }).getAttribute('href'),
      `https://github.com/etphli/breezer/releases/tag/${tag}`);
    assert.equal(await page.locator('#sha').textContent(), sha);
    assert.equal(requests(), 1, 'homepage and download reuse the same validated release');
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    await page.waitForURL(`${origin}/#tour`);
    assert.equal(await page.evaluate(() => document.querySelector(':target')?.id), 'tour');
    await page.goBack();
    const fallback = await browser.newPage();
    await fallback.route(apiURL, route => route.fulfill({ json: { tag_name: 'v2.0.0', assets: [
      { name: 'Breezer-v2.0.0-arm64.dmg', state: 'uploaded', size: 2026, digest: `sha256:${sha}` },
      { name: 'Breezer-v2.0.0-arm64.dmg.sha256', state: 'starter', size: 0 },
    ] } }));
    const incomplete = fallback.waitForResponse(apiURL);
    await fallback.goto(`${origin}/download`);
    await incomplete;
    await fallback.waitForLoadState('networkidle');
    assert.match(await fallback.locator('[data-download]').getAttribute('href'), /\/v1\.4\.1\//);
    assert.equal(await fallback.locator('#sha').textContent(), 'c87c63f75429e464273b9cd14b5467bc7dbeac9f1f6e8e52c0d9ecc600b5985b');
    await fallback.close();
    await page.getByRole('link', { name: 'Privacy policy', exact: true }).click();
    await page.getByRole('heading', { name: 'Your browsing. Your business.' }).waitFor();
    assert.equal(await page.locator('article section').count(), 9);
    await page.screenshot({ path: `${evidence}/privacy-desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `${evidence}/privacy-mobile.png`, fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(`${origin}/dashboard`); await page.waitForFunction(() => document.querySelector('#downloads').textContent === '14');
    assert.equal(await page.locator('#mau').innerText(), '0'); assert.equal(await page.locator('#hours').innerText(), '0');
    assert.equal(await page.locator('#empty').isVisible(), true); assert.equal(await page.locator('#chart rect').count(), 30);
    await page.screenshot({ path: `${evidence}/dashboard-desktop.png`, fullPage: true });
    fail = true; await page.getByRole('button', { name: 'Refresh data' }).click(); await page.locator('#error').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#downloads').innerText(), '14');
    fail = false; await page.getByRole('button', { name: 'Refresh data' }).click(); await page.locator('#error').waitFor({ state: 'hidden' });
    fixture.series.at(-1).seconds = 7200; fixture.series.at(-1).users = 2; fixture.seconds = 7200; fixture.mau = 2;
    await page.getByRole('button', { name: 'Refresh data' }).click(); await page.waitForFunction(() => document.querySelector('#hours').textContent === '2');
    assert.equal(await page.locator('#empty').isVisible(), false);
    await page.getByText('View daily measurements', { exact: true }).click(); assert.equal(await page.locator('#daily tr').count(), 30);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `${evidence}/dashboard-mobile.png`, fullPage: true });
    await page.goto(`${origin}/settings-test`); const control = page.getByRole('checkbox'); await control.waitFor(); await page.waitForFunction(() => !document.querySelector('#usage-enabled').disabled);
    assert.equal(await control.isChecked(), true); await control.focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => window.saved['breezer.usage.enabled'] === false); assert.equal(await control.isChecked(), false);
    await page.keyboard.press('Space'); await page.waitForFunction(() => window.saved['breezer.usage.enabled'] === true);
  }

  try {
    browser = await chromium.launch({ executablePath, headless: true });
    // Separate contexts keep the demo's theme, viewport and session storage local.
    await Promise.all([checkDemo(), checkPages()]);
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  }
});
