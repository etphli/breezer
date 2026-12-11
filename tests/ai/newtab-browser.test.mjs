import { captureScreenshot, sharedBrowser } from './browser-test-utils.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOW, SITES, CONNECTED, at, installFixture } from './newtab-browser-fixture.mjs';
import { captureStablePanel } from './ui-evidence-capture.mjs';

// Drives the shipped newtab.html in a real browser against a chrome.* fixture
// that answers the 'breezer-newtab' port. Sites and items below are test data.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../features/ai/extension');
const evidence = process.env.BREEZER_AI_EVIDENCE || '/tmp/breezer-ai-evidence';
const executablePath = process.env.BREEZER_TEST_BROWSER || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
let chromium = null;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch { /* reported by skip below */ }
const skip = !chromium ? 'playwright is not installed' : (executablePath && !existsSync(executablePath) ? `no browser at ${executablePath}` : false);
const launchBrowser = sharedBrowser(chromium, { executablePath, headless: true });

const COLORS = ['#1a73e8', '#c2410c', '#0f766e', '#7c3aed', '#be123c', '#15803d', '#b45309', '#334155', '#0e7490'];
function favicon(pageUrl) {
  const host = new URL(pageUrl).hostname;
  const color = COLORS[[...host].reduce((sum, c) => sum + c.charCodeAt(0), 0) % COLORS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22" font-family="Helvetica" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">${host[0]?.toUpperCase() || '?'}</text></svg>`;
}

async function startServer() {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/favicon.ico') { response.writeHead(204).end(); return; }
      if (url.pathname === '/_favicon/') {
        response.setHeader('Content-Type', 'image/svg+xml');
        response.end(favicon(url.searchParams.get('pageUrl')));
        return;
      }
      const path = resolve(root, `.${url.pathname}`);
      if (!path.startsWith(`${root}/`)) throw new Error('Outside fixture root');
      const content = await readFile(path);
      response.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript' })[extname(path)] || 'application/octet-stream');
      response.end(content);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function withPage(browser, base, options, fn) {
  const { viewport = { width: 1440, height: 900 }, colorScheme = 'light', reducedMotion = 'reduce', ...fixture } = options;
  const context = await browser.newContext({ viewport, colorScheme, reducedMotion, locale: 'en-US' });
  await context.addInitScript(installFixture, { experiments: { newTabComposer: false }, ...fixture });
  const page = await context.newPage();
  if (fixture.hang) await page.clock.install({ time: NOW });
  else await page.clock.setFixedTime(NOW);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`${message.text()} ${message.location().url}`); });
  try {
    await page.goto(`${base}/newtab.html`);
    await fn(page, context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

test('a fresh New Tab shows cached icons while Organato and favicon requests are blocked', { skip }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    await withPage(browser, base, { view: CONNECTED, hang: true, experiments: {} }, async (page, context) => {
      await page.locator('#composer-sites .has-icon').first().waitFor({ timeout: 4000 });
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('newtab.icons.v1'))?.length === 8);
      assert.equal(await page.locator('#organato').getAttribute('data-state'), 'loading');
      let iconRequests = 0;
      await context.route('**/_favicon/**', route => { iconRequests++; return route.abort(); });
      const next = await context.newPage();
      await next.clock.setFixedTime(NOW);
      await next.goto(`${base}/newtab.html`);
      await next.waitForFunction(() => document.querySelectorAll('#composer-sites .has-icon img[src^="data:image/png;base64,"]').length === 8);
      assert.equal(await next.locator('#organato').getAttribute('data-state'), 'loading');
      assert.equal(iconRequests, 0);
      assert.equal(await next.getByRole('link', { name: 'Mail', exact: true }).getAttribute('href'), SITES[0].url);
    });
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

test('first paint uses the compact default and resolves ambiguous legacy layouts before showing them', { skip }, async () => {
  const server = await startServer();
  let browser;
  try {
    browser = await launchBrowser();
    for (const scenario of ['fresh', 'legacy-default', 'legacy-opt-out']) {
      const page = await browser.newPage();
      await page.addInitScript(installFixture, {
        view: CONNECTED, experiments: scenario === 'legacy-opt-out' ? { newTabComposer: false } : {},
      });
      if (scenario !== 'fresh') await page.addInitScript(() => {
        localStorage.setItem('breezer.newtab.experiments', JSON.stringify({ composer: false }));
      });
      let resume;
      const moduleReady = new Promise(resolve => { resume = resolve; });
      await page.route('**/newtab.js', async route => { await moduleReady; await route.continue(); });
      const composer = page.locator('#composer-form');
      let first;
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}/newtab.html`, { waitUntil: 'commit' });
        await composer.waitFor({ state: 'attached' });
        if (scenario === 'fresh') {
          assert.equal(await page.locator('html').getAttribute('data-composer'), 'on');
          first = await composer.boundingBox();
        } else {
          assert.equal(await composer.isVisible(), false, 'No stale layout is painted on upgrade');
        }
      } finally { resume(); }
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await composer.isVisible(), true);
      assert.equal(await page.locator('html').getAttribute('data-composer'), scenario === 'legacy-opt-out' ? null : 'on');
      if (first) assert.equal((await composer.boundingBox()).y, first.y);
      await page.close();
    }
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

test('the Organato box stays in place while a burst of New Tabs loads', { skip }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const longTitle = 'A longer shortcut title that takes two lines';
  const siteCases = {
    full: SITES.map(site => ({ ...site, title: longTitle })),
    few: SITES.slice(0, 1),
    empty: [],
  };
  let browser;
  try {
    browser = await launchBrowser();
    await mkdir(evidence, { recursive: true });
    for (const [width, locale = 'en-US', date = NOW] of [
      [1440], [872], [871], [420], [401, 'de-DE', new Date(2026, 8, 10, 10)], [320],
    ]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale });
      try {
        let resume;
        const moduleReady = new Promise(resolve => { resume = resolve; });
        await context.route('**/newtab.js', async route => { await moduleReady; await route.continue(); });
        await context.addInitScript(installFixture, { experiments: { newTabComposer: false }, view: CONNECTED, siteCases });
        await context.addInitScript(() => {
          localStorage.setItem('breezer.newtab.experiments', JSON.stringify({ version: 2, composer: false }));
          window.sheetTops = {};
          new MutationObserver(() => {
            const sheet = document.querySelector('.sheet');
            if (!sheet?.querySelector('#organato-lists') || !document.querySelector('link[rel="stylesheet"]').sheet) return;
            const sites = document.getElementById('sites');
            const placeholders = sites.querySelector('.placeholder');
            if (!placeholders && sites.hasAttribute('aria-busy')) return;
            const phase = placeholders ? 'placeholders' : sheet.querySelector('#organato').dataset.state === 'ready' ? 'ready' : 'sites';
            window.sheetTops[phase] ??= sheet.getBoundingClientRect().top;
          }).observe(document, { childList: true, subtree: true, attributes: true });
        });
        const pages = await Promise.all(Object.keys(siteCases).map(() => context.newPage()));
        let initial;
        try {
          initial = await Promise.all(pages.map(async (page, index) => {
            await page.clock.setFixedTime(date);
            await page.goto(`${base}/newtab.html?sites=${Object.keys(siteCases)[index]}`, { waitUntil: 'commit' });
            await page.waitForFunction(() => document.querySelector('.sheet') && document.querySelector('link[rel="stylesheet"]').sheet);
            return page.locator('.sheet').evaluate(sheet => sheet.getBoundingClientRect().top);
          }));
          if (width === 1440) await pages[0].screenshot({ path: `${evidence}/newtab-organato-burst-initial.png` });
        } finally { resume(); }
        const samples = await Promise.all(pages.map(async (page, index) => {
          await page.waitForSelector('html[data-loaded="true"]');
          return { ...await page.evaluate(() => window.sheetTops), initial: initial[index] };
        }));
        for (const sample of samples) assert.deepEqual(Object.keys(sample).sort(), ['initial', 'placeholders', 'ready', 'sites']);
        const tops = samples.flatMap(Object.values);
        assert.ok(Math.max(...tops) - Math.min(...tops) < 1, `${width}px: ${JSON.stringify(samples)}`);
        if (width === 1440) await pages[0].screenshot({ path: `${evidence}/newtab-organato-burst-ready.png`, animations: 'disabled' });
      } finally { await context.close(); }
    }
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

test('parallel New Tabs merge icons and refresh retries a shortcut that used Chromium’s default', { skip }, async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext();
    const missing = { title: 'New site', url: 'https://new-site.example/' };
    await context.addInitScript(installFixture, {
      experiments: { newTabComposer: false },
      view: CONNECTED, siteCases: { first: [SITES[0], missing], second: [SITES[1]] },
    });
    let ready, started = 0, known = false;
    const bothPages = new Promise(resolve => { ready = resolve; });
    await context.route('**/_favicon/**', async route => {
      const url = new URL(route.request().url()).searchParams.get('pageUrl');
      if ([SITES[0].url, SITES[1].url].includes(url)) {
        if (++started === 2) ready();
        await bothPages;
      }
      const useDefault = url === 'about:blank' || (url === missing.url && !known);
      await route.fulfill({ contentType: 'image/svg+xml', body: favicon(useDefault ? 'https://default.invalid/' : url) });
    });
    const first = await context.newPage();
    const second = await context.newPage();
    await Promise.all([first.goto(`${base}/newtab.html?sites=first`), second.goto(`${base}/newtab.html?sites=second`)]);
    await first.bringToFront();
    const cachedUrls = page => page.evaluate(() => JSON.parse(localStorage.getItem('newtab.icons.v1'))?.map(entry => entry.url));
    await first.waitForFunction(() => JSON.parse(localStorage.getItem('newtab.icons.v1'))?.length >= 2, null, { polling: 50 });
    assert.deepEqual((await cachedUrls(first)).sort(), [SITES[0].url, SITES[1].url].sort());
    assert.equal(await first.getByRole('link', { name: 'New site', exact: true }).locator('.site-monogram').isVisible(), true);
    known = true;
    await first.getByRole('button', { name: 'Refresh', exact: false }).click();
    await first.waitForFunction(url => JSON.parse(localStorage.getItem('newtab.icons.v1'))?.some(entry => entry.url === url), missing.url);
    assert.deepEqual((await cachedUrls(first)).sort(), [SITES[0].url, SITES[1].url, missing.url].sort());
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

test('Organato leaves room for the New Tab background beside the AI sidebar', { skip }, async () => {
  await mkdir(evidence, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    await withPage(browser, base, {
      view: CONNECTED,
      colorScheme: 'dark',
      viewport: { width: 1056, height: 824 },
    }, async (page) => {
      await page.waitForSelector('#organato[data-state="ready"]');
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-sidebar-width.png` });
      for (const width of [1056, 420, 1440]) {
        await page.setViewportSize({ width, height: 824 });
        const { left, right, overflow } = await page.locator('.sheet').evaluate(sheet => {
          const rect = sheet.getBoundingClientRect();
          const { clientWidth, scrollWidth } = document.documentElement;
          return { left: rect.left, right: clientWidth - rect.right, overflow: scrollWidth > clientWidth };
        });
        assert.ok(left >= 16 && right >= 16 && left === right, `${width}px viewport has gutters of ${left}px and ${right}px`);
        assert.equal(overflow, false, `${width}px viewport has horizontal overflow`);
      }
    });
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

test('new tab renders sites and Organato lanes across states', { skip }, async () => {
  await mkdir(evidence, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    await withPage(browser, base, { view: CONNECTED, appearance: { theme: 'mint', colorMode: 'light' } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 8);
      assert.equal(await page.textContent('#today'), 'Thursday, October 29');
      assert.deepEqual(await page.evaluate(() => window.fx.requests.map(({ name, type, refresh }) => ({ name, type, refresh }))), [{ name: 'breezer-newtab', type: 'view', refresh: false }]);

      // One row below the date, with room for useful content underneath.
      const tops = await page.$$eval('.site:not(.site-add)', (items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
      assert.equal(tops.length, 8);
      assert.equal(new Set(tops).size, 1);
      const date = await page.locator('#today').boundingBox();
      assert.ok(tops[0] >= date.y + date.height + 12 && tops[0] < 900 * .3, `sites row at ${tops[0]}px`);
      assert.equal(await page.getAttribute('.site-link', 'href'), 'https://mail.example.com/');

      assert.equal(await page.getAttribute('#organato', 'data-state'), 'ready');
      assert.equal(await page.isHidden('#organato-status'), true);
      // Two lanes only: one Upcoming list and To-dos, with no Exams/Assignments headings.
      assert.deepEqual(await page.$$eval('.lane-title', (nodes) => nodes.map((node) => node.firstChild.textContent.trim())), ['Upcoming', 'To-dos']);
      assert.deepEqual(await page.$$eval('[data-count]', (nodes) => nodes.map((node) => node.textContent)), ['7', '2']);
      const upcoming = await page.$$eval('[data-list="upcoming"] .item', (rows) => rows.map((row) => ({
        title: row.querySelector('.item-title').textContent,
        urgency: row.dataset.urgency,
        when: row.querySelector('.item-when').textContent,
        exam: Boolean(row.querySelector('.item-kind')),
      })));
      assert.deepEqual(upcoming.map(({ title }) => title), [
        'Reading reflection', 'History essay draft', 'Chemistry unit 3 test', 'Lab report: titration',
        'Biology field study presentation', 'Spanish oral exam', 'Problem set 7',
      ]);
      assert.deepEqual(upcoming.map(({ urgency }) => urgency), ['overdue', 'today', 'soon', 'soon', 'later', 'later', 'later']);
      assert.deepEqual(upcoming.map(({ exam }) => exam), [false, false, true, false, true, true, false]);
      assert.equal(upcoming[0].when, 'Due yesterday');
      assert.equal(upcoming[4].when, 'In 4 days, Nov 2');
      assert.equal(await page.getAttribute('[data-list="upcoming"] a.item-title', 'href'), 'https://canvas.example.edu/a1');
      assert.deepEqual(await page.$$eval('[data-list="todos"] .item-title', (nodes) => nodes.map((node) => node.textContent)), ['Email group about slides', 'Return library books']);
      // Each title appears once on the whole page.
      const titles = await page.$$eval('.item-title', (nodes) => nodes.map((node) => node.textContent));
      assert.equal(new Set(titles).size, titles.length);
      // Side by side on wide windows, Upcoming the wider of the two.
      const [wide, narrow] = await page.$$eval('.lane', (lanes) => lanes.map((lane) => lane.getBoundingClientRect()).map(({ top, width }) => ({ top, width })));
      assert.equal(wide.top, narrow.top);
      assert.ok(wide.width > narrow.width * 1.4, `lanes ${wide.width} / ${narrow.width}`);
      assert.equal(await page.textContent('[data-list="todos"] .item:last-child .item-when'), 'No due date');
      await captureScreenshot(page, { path: `${evidence}/newtab-connected-light.png` });

      assert.equal(await page.getByRole('searchbox').count(), 0);
      assert.deepEqual(await tabStops(page, 2), ['composer-send', 'https://mail.example.com/']);
      await captureScreenshot(page, { path: `${evidence}/newtab-keyboard-focus.png`, clip: { x: 0, y: 0, width: 1440, height: 460 } });
      // Refresh asks exactly once more and never on its own.
      await page.click('#refresh');
      await page.waitForFunction(() => window.fx.requests.length === 2);
      assert.equal(await page.evaluate(() => window.fx.requests[1].refresh), true);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.fx.requests.length), 2);

    });

    await withPage(browser, base, { view: CONNECTED }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      const mail = '.site-link[href="https://mail.example.com/"]';
      await page.getByRole('button', { name: 'Remove Mail shortcut', exact: true }).click();
      await page.waitForFunction(selector => !document.querySelector(selector), mail);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await page.waitForSelector(mail);
      await page.getByRole('button', { name: 'Remove Mail shortcut', exact: true }).click();
      await page.waitForFunction(selector => !document.querySelector(selector), mail);
      assert.ok(page.url().includes('newtab.html'), 'Remove must not open the site');
      await page.reload();await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.locator(mail).count(), 0, 'removal persists after reload');
      const canvas = '.site-link[href="https://canvas.example.edu/"]';
      await page.locator(canvas).click({ button: 'right' });
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.href), 'https://canvas.example.edu/');
      await page.locator(canvas).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Remove shortcut', exact: true }).click();
      await page.waitForFunction(selector => !document.querySelector(selector), canvas);
      await page.getByRole('button', { name: 'Restore shortcuts', exact: true }).click();
      await page.waitForSelector(mail);await page.waitForSelector(canvas);
      await page.route('https://mail.example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Mail fixture</title>Mail' }));
      const blockedClick = await page.evaluate(selector => {
        let prevented;
        document.addEventListener('click', event => {
          prevented = event.defaultPrevented;
          event.preventDefault();
        }, { once: true });
        document.querySelector(selector).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        return prevented;
      }, mail);
      assert.equal(blockedClick, false, 'normal clicks keep immediate native link navigation');
      await Promise.all([page.waitForURL('https://mail.example.com/'), page.locator(mail).click()]);
      assert.equal(await page.title(), 'Mail fixture', 'single click still opens the site');
    });

    await withPage(browser, base, { view: CONNECTED, appearance: { theme: 'tide', colorMode: 'dark' } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.tone, document.documentElement.dataset.scheme]), ['tide', 'dark']);
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 8);
      await captureScreenshot(page, { path: `${evidence}/newtab-connected-dark-tide.png` });
    });

    // Without the bridge the OS scheme is followed.
    await withPage(browser, base, { view: CONNECTED, colorScheme: 'dark' }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.scheme), 'dark');
    });

    await withPage(browser, base, { view: CONNECTED, viewport: { width: 420, height: 860 } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      const visible = await page.$$eval('.site', (items) => items.filter((item) => item.offsetParent).map((item) => Math.round(item.getBoundingClientRect().top)));
      assert.equal(visible.length, 9, 'all eight shortcuts and Add remain available at narrow widths');
      assert.equal(new Set(visible).size, 3, 'shortcuts form complete rows without clipped tiles');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 420), true);
      const todos = page.getByRole('button', { name: /^To-dos/ });
      assert.equal(await page.locator('#upcoming-lane').isVisible(), true);
      assert.equal(await page.locator('#todos-lane').isVisible(), false);
      await captureScreenshot(page, { path: `${evidence}/newtab-narrow.png`, fullPage: true });
      await todos.click();
      assert.equal(await todos.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#todos-lane').isVisible(), true);
      assert.equal(await page.locator('#upcoming-lane').isVisible(), false);
      await captureScreenshot(page, { path: `${evidence}/newtab-narrow-todos.png` });
      await page.evaluate(() => { history.replaceState(null, '', location.pathname); scrollTo(0, 0); });
      const lastSite = page.locator('.site:not(.site-add) a').last();
      await lastSite.focus();
      const lastBox = await lastSite.boundingBox();
      assert.ok(lastBox.x >= 0 && lastBox.x + lastBox.width <= 420, 'keyboard focus reveals the last shortcut');
      const addBox = await page.locator('.site-add-button').boundingBox();
      assert.ok(addBox.x >= 0 && addBox.x + addBox.width <= 420, 'Add stays inside the window');
    });

    await withPage(browser, base, { view: { topSites: SITES.slice(0, 5), organato: { enabled: true, connected: false } } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'setup');
      assert.equal(await page.getAttribute('#organato-action a', 'href'), 'workspace.html#/settings');
      assert.match(await page.textContent('#organato-status'), /Connect Organato/);
      await captureScreenshot(page, { path: `${evidence}/newtab-setup.png` });
    });

    await withPage(browser, base, { view: { topSites: [], organato: { enabled: true, connected: true, error: 'The API key was rejected (401).' } } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'error');
      assert.equal(await page.isVisible('#sites-empty'), true);
      assert.match(await page.textContent('#organato-status'), /API key was rejected/);
      assert.doesNotMatch(await page.textContent('#organato-status'), /401/);
      const layout = await page.evaluate(() => {
        const rect = id => document.getElementById(id).getBoundingClientRect();
        return { alertWidth: rect('organato-status').width, columnWidth: rect('organato').width, addLeft: document.querySelector('.site-add .site-name').getBoundingClientRect().left, dateLeft: rect('today').left, emptyGap: rect('sites-empty').top - document.querySelector('.site-add-button').getBoundingClientRect().bottom };
      });
      assert.ok(Math.abs(layout.alertWidth - layout.columnWidth) < 1, 'New-tab error spans the content column');
      assert.ok(Math.abs(layout.addLeft - layout.dateLeft) < 1, 'Empty shortcut aligns with the date');
      assert.ok(layout.emptyGap < 48, 'Empty hint stays with its shortcut control');
      await captureScreenshot(page, { path: `${evidence}/newtab-error.png` });
    });

    await withPage(browser, base, { view: { topSites: [], organato: { enabled: false } } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'disabled');
    });

    // Same titles with different IDs stay separate; a refresh error keeps the last items.
    const stale = {
      topSites: SITES.slice(0, 3),
      organato: {
        enabled: true, connected: true, error: 'Organato timed out. Try again.',
        exams: [{ id: 'q1', title: 'Weekly quiz', dueAt: at(2, 10), subject: 'Maths' }],
        assignments: [{ id: 'q2', title: 'Weekly quiz', dueAt: at(9, 10), subject: 'Maths' }, { id: 'q1', title: 'Weekly quiz', dueAt: at(2, 10), subject: 'Maths' }],
        todos: [],
      },
    };
    await withPage(browser, base, { view: stale }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'ready');
      assert.match(await page.textContent('#organato-status'), /Showing the last update.*timed out/);
      assert.equal(await page.getAttribute('#organato', 'data-stale'), 'true', 'stale items carry an explicit notice state');
      assert.deepEqual(await page.$$eval('[data-list="upcoming"] .item-when', (nodes) => nodes.map((node) => node.textContent)), ['In 2 days, Oct 31, 10:00 AM', 'In 9 days, Nov 7, 10:00 AM']);
      assert.equal(await page.textContent('[data-list="todos"] .item-empty'), 'Nothing on your to-do list.');
      await captureScreenshot(page, { path: `${evidence}/newtab-stale-same-title.png` });
    });

    // A failed manual refresh keeps the merged list it already had.
    await withPage(browser, base, { view: CONNECTED }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      await page.evaluate(() => { const connect = window.chrome.runtime.connect; window.chrome.runtime.connect = () => { window.chrome.runtime.connect = connect; throw new Error('Breezer closed the connection.'); }; });
      await page.click('#refresh');
      await page.waitForFunction(() => /Showing the last update/.test(document.getElementById('organato-status').textContent));
      assert.equal(await page.$$eval('[data-list="upcoming"] .item', (rows) => rows.length), 7);
    });

    // Loading, then a bounded wait when the background never answers.
    await withPage(browser, base, { view: CONNECTED, hang: true }, async (page) => {
      assert.equal(await page.getAttribute('#organato', 'aria-busy'), 'true');
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 8);
      await captureScreenshot(page, { path: `${evidence}/newtab-loading.png` });
      await page.clock.fastForward(65000);
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'unavailable');
      assert.match(await page.textContent('#organato-status'), /too long.*Refresh/);
    });

    // Hostile values stay text; unsafe URLs never become links.
    const hostile = {
      topSites: [{ title: '<img src=x onerror=alert(1)>', url: 'https://x.example/' }, { title: 'Script', url: 'javascript:alert(1)' }],
      organato: { connected: true, exams: [{ title: '<script>alert(1)</script>', dueAt: at(2), url: 'javascript:alert(1)', subject: '<b>bold</b>' }] },
    };
    await withPage(browser, base, { view: hostile }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.$$eval('.site:not(.site-add)', (items) => items.length), 1);
      assert.equal(await page.textContent('.site-name'), '<img src=x onerror=alert(1)>');
      assert.equal(await page.$('[data-list="upcoming"] a'), null);
      assert.equal(await page.textContent('[data-list="upcoming"] .item-title'), '<script>alert(1)</script>');
      assert.equal(await page.$$eval('main script, main img, main b', (nodes) => nodes.length), 0);
    });
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally {
      await new Promise(done => server.close(done));
    }
  }
});


test('add shortcuts by URL and open tab, persist across reload and keep Add visible on narrow screens', { skip }, async () => {
 const server = await startServer(); const base = `http://127.0.0.1:${server.address().port}`;
 let browser;
 try {
   browser = await launchBrowser();
   await withPage(browser, base, { view: CONNECTED }, async page => {
  await page.waitForSelector('html[data-loaded="true"]');
  await page.getByRole('button', { name: 'Add shortcut', exact: true }).click();
  await page.getByRole('combobox').fill('javascript:alert(1)');
  await page.getByRole('combobox').press('Enter');
  await page.waitForSelector('#shortcut-add-input[aria-invalid="true"]');
  await page.getByRole('combobox').fill('custom.example.com');
  await page.getByRole('combobox').press('Enter');
  await page.waitForSelector('.site-link[href="https://custom.example.com/"]');
  await page.reload(); await page.waitForSelector('.site-link[href="https://custom.example.com/"]');
  await page.getByRole('button', { name: 'Add shortcut', exact: true }).click();
  await page.getByRole('combobox').fill('Open project');
  await page.getByRole('option', {name: /Open project/}).waitFor();
  await page.getByRole('combobox').press('ArrowDown'); await page.getByRole('combobox').press('Enter');
  await page.waitForSelector('.site-link[href="https://project.example.com/"]');
  await page.setViewportSize({width:375,height:800});
  assert.equal(await page.getByRole('button', { name: 'Add shortcut', exact: true }).isVisible(),true);
  await page.getByRole('button', { name: 'Add shortcut', exact: true }).click();
  await page.getByRole('combobox').press('Escape');
  assert.equal(await page.locator('#shortcut-add').evaluate(x=>x.matches(':popover-open')), false);
  await page.setViewportSize({width:1440,height:900});
  const checks = [{ file: 'newtab-custom-shortcuts.png', ...await captureStablePanel(page, `${evidence}/newtab-custom-shortcuts.png`) }];
  await page.getByRole('button', { name: 'Add shortcut', exact: true }).click();
  await page.getByRole('combobox').fill('project');
  await page.getByRole('option', {name: /Open project/}).waitFor();
  checks.push({ file: 'newtab-add-popover.png', ...await captureStablePanel(page, `${evidence}/newtab-add-popover.png`, { surfaceSelector: '#shortcut-add' }) });
  assert.equal(await page.locator('.settings-link').count(), 1);
  assert.equal(await page.locator('main.sheet').count(), 1);
  await writeFile(`${evidence}/newtab-capture-geometry.json`, JSON.stringify({ settingsLinks: 1, agendaSheets: 1, captures: checks }, null, 2));
 }); } finally { try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); } }
});


// Organato off: the whole lower sheet goes, whatever the answer carries.
test('saved Organato tasks display during a blocked refresh, after reload and on recovery', { skip }, async () => {
  await mkdir(evidence, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const cachedView = { ...CONNECTED, organato: { ...CONNECTED.organato, cached: true, syncedAt: '2026-10-28T21:36:00Z' } };
  const failedView = { ...cachedView, organato: { ...cachedView.organato, error: 'fetch failed' } };
  try {
    browser = await launchBrowser();
    await withPage(browser, base, { cachedView, view: failedView, delay: 1200 }, async page => {
      await page.waitForFunction(() => document.querySelectorAll('[data-list="upcoming"] .item').length === 7);
      assert.equal(await page.getAttribute('#refresh', 'aria-busy'), 'true', 'tasks render before the network finishes');
      assert.match(await page.textContent('#organato-status'), /Showing saved data from.*Refreshing/);
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'ready');
      assert.equal(await page.getAttribute('#organato', 'data-stale'), 'true');
      assert.match(await page.textContent('#organato-status'), /Showing saved data from.*Could not refresh/);
      assert.equal(await page.locator('#organato-action a').count(), 0);
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-cached-offline.png` });
      await page.reload();
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.locator('[data-list="upcoming"] .item').count(), 7);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-cached-narrow.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-cached-dark.png` });
      await page.evaluate(value => { window.fx.view = value; window.fx.delay = 0; }, CONNECTED);
      await page.click('#refresh');
      await page.waitForFunction(() => document.getElementById('organato-status').hidden);
      assert.equal(await page.getAttribute('#organato', 'data-stale'), 'false');
    });
    const empty = { organato: { enabled: true, connected: true, cached: true, syncedAt: '2026-10-28T21:36:00Z', error: 'fetch failed' } };
    await withPage(browser, base, { view: empty }, async page => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal(await page.getAttribute('#organato', 'data-state'), 'ready');
      assert.match(await page.textContent('[data-list="upcoming"]'), /No exams or assignments/);
      assert.match(await page.textContent('#organato-status'), /Showing saved data/);
    });
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally { await new Promise(done => server.close(done)); }
  }
});

const OFF_SWITCHES = { enabled: false, dashboardEnabled: true };
const CACHED_OFF = { topSites: SITES.slice(0, 6), organato: { ...CONNECTED.organato, enabled: false, error: 'Old refresh failure' } };
async function organatoGone(page) {
  return page.evaluate(() => {
    const sheet = document.querySelector('.sheet');
    const top = document.getElementById('today').getBoundingClientRect().top;
    const bottom = document.getElementById('sites').getBoundingClientRect().bottom;
    return {
      hidden: sheet.hidden && sheet.getBoundingClientRect().height === 0,
      // Not visible, not read out, and nothing focusable inside.
      text: /Organato|Loading your exams|Refresh/.test(document.body.innerText),
      refreshVisible: Boolean(document.getElementById('refresh').offsetParent),
      flag: document.documentElement.dataset.organato,
      skyCentre: Math.round((top + bottom) / 2),
      height: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
    };
  });
}
async function tabStops(page, count) {
  const stops = [];
  for (let at = 0; at < count; at += 1) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => document.activeElement.getAttribute('href') || document.activeElement.id || document.activeElement.textContent.trim()));
  }
  return stops;
}

test('Organato off removes the whole section and follows the switch live', { skip, timeout: 120_000 }, async () => {
  await mkdir(evidence, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    // An "off" answer that still carries cached items, a connection and an error.
    await withPage(browser, base, { view: CACHED_OFF, appearance: { theme: 'mint', colorMode: 'light' } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 6);
      const state = await organatoGone(page);
      assert.deepEqual({ hidden: state.hidden, text: state.text, refreshVisible: state.refreshVisible, flag: state.flag, overflow: state.overflow }, { hidden: true, text: false, refreshVisible: false, flag: 'off', overflow: false });
      assert.ok(state.skyCentre < state.height * 0.35, 'the date keeps its top anchor with the agenda off');
      assert.equal(await page.locator('.item, .item-empty, #organato-action a').count(), 0);
      assert.equal(await page.getByRole('heading', { name: /Organato/ }).count(), 0);
      assert.equal(await page.getByRole('status').filter({ hasText: /Organato/ }).count(), 0);
      assert.deepEqual(await tabStops(page, 2), ['composer-send', 'https://mail.example.com/']);
      await page.locator('.site-add-button').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.closest('.sheet')), null, 'nothing in the hidden sheet takes focus');
      await page.locator('.site-link').first().focus();
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-off-keyboard-focus.png` });
      await page.evaluate(() => document.activeElement.blur());
      await page.mouse.move(1, 1);
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-off-light.png`, animations: 'disabled' });
      // Shortcut controls still work with Organato off.
      await page.getByRole('button', { name: 'Remove Mail shortcut', exact: true }).click();
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await page.waitForSelector('.site-link[href="https://mail.example.com/"]');
    });

    await withPage(browser, base, { view: CACHED_OFF, appearance: { theme: 'tide', colorMode: 'dark' } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 6);
      assert.equal((await organatoGone(page)).hidden, true);
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-off-dark.png` });
    });

    await withPage(browser, base, { view: CACHED_OFF, viewport: { width: 375, height: 760 } }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      const state = await organatoGone(page);
      assert.equal(state.hidden, true);
      assert.equal(state.overflow, false, 'no scrolling at 375px');
      assert.equal(await page.getByRole('button', { name: 'Add shortcut', exact: true }).isVisible(), true);
      await captureScreenshot(page, { path: `${evidence}/newtab-organato-off-narrow.png` });
    });

    // A saved "off" hides the sheet before any answer, so loading never flashes it.
    await withPage(browser, base, { view: CONNECTED, hang: true, switches: OFF_SWITCHES }, async (page) => {
      await page.waitForFunction(() => document.documentElement.dataset.organato === 'off');
      assert.equal((await organatoGone(page)).hidden, true);
      await page.waitForFunction(() => document.querySelectorAll('.site-icon.has-icon').length === 8);
    });

    // A saved "off" beats a late or mismatched answer that still says on, and survives reload.
    await withPage(browser, base, { view: CONNECTED, switches: OFF_SWITCHES }, async (page) => {
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal((await organatoGone(page)).hidden, true);
      await page.reload();
      await page.waitForSelector('html[data-loaded="true"]');
      assert.equal((await organatoGone(page)).hidden, true);
    });

    // Live: two open new tabs follow a switch made elsewhere, including over an in-flight answer.
    await withPage(browser, base, { view: CONNECTED }, async (page, context) => {
      await page.waitForSelector('html[data-loaded="true"]');
      const other = await context.newPage();
      await other.goto(`${base}/newtab.html`);
      await other.waitForSelector('html[data-loaded="true"]');
      for (const tab of [page, other]) assert.equal(await tab.getAttribute('#organato', 'data-state'), 'ready');

      const dateAnchor = await other.locator('#today').boundingBox();
      const readySheet = await other.locator('.sheet').boundingBox();
      await captureScreenshot(other, { path: `${evidence}/newtab-state-ready.png` });
      // A slow refresh is on its way when Organato is turned off.
      await page.evaluate(() => { window.fx.delay = 600; });
      await page.click('#refresh');
      await page.evaluate((value) => window.chrome.storage.local.set({ 'organato.switches.v1': value }), OFF_SWITCHES);
      for (const tab of [page, other]) await tab.waitForFunction(() => document.querySelector('.sheet').hidden);
      await page.waitForFunction(() => document.getElementById('refresh').getAttribute('aria-busy') === null);
      await page.waitForTimeout(200);
      assert.equal((await organatoGone(page)).hidden, true, 'the late "on" answer does not bring it back');
      assert.equal((await organatoGone(other)).hidden, true);
      const offAnchor = await other.locator('#today').boundingBox();
      assert.ok(Math.abs(dateAnchor.x - offAnchor.x) < 1 && Math.abs(dateAnchor.y - offAnchor.y) < 1, 'the date stays anchored across the live off switch');
      await captureScreenshot(other, { path: `${evidence}/newtab-state-off.png` });

      // Back on: the loading sheet shows, a fresh request goes out and the lanes return.
      const before = await other.evaluate(() => window.fx.requests.length);
      await page.evaluate(() => { window.fx.delay = 400; });
      await other.evaluate(() => { window.fx.delay = 400; });
      await page.evaluate(() => window.chrome.storage.local.set({ 'organato.switches.v1': { enabled: true, dashboardEnabled: true } }));
      await other.waitForFunction(() => !document.querySelector('.sheet').hidden && document.getElementById('organato').getAttribute('aria-busy') === 'true');
      assert.match(await other.textContent('#organato-status'), /Loading/);
      assert.equal(await other.getAttribute('#organato', 'data-state'), 'loading');
      const loadingSheet = await other.locator('.sheet').boundingBox();
      const loadingAnchor = await other.locator('#today').boundingBox();
      assert.ok(Math.abs(dateAnchor.x - loadingAnchor.x) < 1 && Math.abs(dateAnchor.y - loadingAnchor.y) < 1, 'the date stays anchored while reloading');
      assert.ok(Math.abs(readySheet.y - loadingSheet.y) < 1 && Math.abs(readySheet.height - loadingSheet.height) < 1, `loading reserves the full desktop agenda footprint: ready ${readySheet.height} at ${readySheet.y}, loading ${loadingSheet.height} at ${loadingSheet.y}`);
      await captureScreenshot(other, { path: `${evidence}/newtab-organato-reenabled-loading.png` });
      for (const tab of [page, other]) await tab.waitForFunction(() => document.getElementById('organato').dataset.state === 'ready');
      assert.equal(await other.evaluate(() => window.fx.requests.length), before + 1);
      assert.equal(await other.$$eval('[data-list="upcoming"] .item', (rows) => rows.length), 7);
      await other.close();
    });
  } finally {
    try { await Promise.all((browser?.contexts() || []).map(context => context.close())); } finally {
      await new Promise(done => server.close(done));
    }
  }
});
