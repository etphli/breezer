// Cold-context new-tab benchmark. Run: node tests/ai/newtab-benchmark.mjs /tmp/newtab-before
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { CONNECTED, installFixture } from './newtab-browser-fixture.mjs';
const output = process.argv[2] || '/tmp/breezer-newtab-benchmark';
const root = resolve(process.env.NEWTAB_ROOT || 'features/ai/extension');
const files = ['newtab.html', 'newtab.css', 'newtab.js', 'newtab-initial-layout.js', 'top-sites.js', 'shortcut-add.js', 'dashboard-preference.js'];
await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
  if (url.pathname === '/_favicon/') {
    res.setHeader('Content-Type', 'image/svg+xml');
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="#23866b"/></svg>');
  }
  try {
    const path = resolve(root, '.' + url.pathname);
    if (!path.startsWith(root + '/')) throw Error();
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript' })[extname(path)] || 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ headless: true });
const rows = [];
try {
  for (let i = 0; i < Number(process.env.RUNS || 30) + 2; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'en-US' });
    await context.addInitScript(installFixture, { view: CONNECTED, experiments: {} });
    await context.addInitScript(() => {
      window.benchmark = { reads: 0, digests: 0 };
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = (...args) => { benchmark.digests++; return digest(...args); };
      const get = chrome.storage.local.get;
      chrome.storage.local.get = (...args) => { benchmark.reads++; return get(...args); };
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function(type, ...args) {
        const result = add.call(this, type, ...args);
        if (this.id === 'composer-form' && type === 'submit') benchmark.interactive = performance.now();
        return result;
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => console.error(error));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto(`http://127.0.0.1:${server.address().port}/newtab.html`);
    await page.waitForFunction(() => document.documentElement.dataset.loaded === 'true' && benchmark.interactive && performance.getEntriesByName('first-contentful-paint').length).catch(async error => { console.error(await page.evaluate(() => ({benchmark, loaded:document.documentElement.dataset.loaded, paint:performance.getEntriesByType('paint')}))); throw error; });
    await page.waitForTimeout(100);
    const perf = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
    const data = await page.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime, interactive: benchmark.interactive, storageReads: benchmark.reads, digestCalls: benchmark.digests, domNodes: document.querySelectorAll('*').length, transferredBytes: performance.getEntriesByType('navigation')[0].transferSize + performance.getEntriesByType('resource').reduce((sum, r) => sum + r.transferSize, 0) }));
    rows.push({ ...data, scriptStyleMs: 1000 * (perf.ScriptDuration + perf.RecalcStyleDuration + perf.LayoutDuration), heapBytes: perf.JSHeapUsedSize });
    if (i === 1) {
      await page.screenshot({ path: `${output}/light.png`, animations: 'disabled' });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(100);
      await page.screenshot({ path: `${output}/dark.png`, animations: 'disabled' });
    }
    await context.close();
  }
} finally { await browser.close(); await new Promise(done => server.close(done)); }
const samples = rows.slice(2);
const summary = Object.fromEntries(Object.keys(samples[0]).map(key => {
  const sorted = samples.map(row => row[key]).sort((a, b) => a - b);
  return [key, { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * .95) - 1] }];
}));
const counts = Object.fromEntries(await Promise.all(files.map(async file => { const source = await readFile(resolve(root, file), 'utf8'); return [file, { lines: source.split('\n').length - 1, bytes: Buffer.byteLength(source) }]; })));
await writeFile(`${output}/results.json`, JSON.stringify({ samples, summary, counts }, null, 2));
console.log(JSON.stringify({ summary, counts }, null, 2));
