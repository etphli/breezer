// Run from the checkout with the tests/ai Playwright dependency installed.
import { chromium } from '../tests/ai/node_modules/playwright/index.mjs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const workloads = process.argv[2] === '--workloads';
const browsers = process.argv.slice(workloads ? 3 : 2);
if (!browsers.length) throw Error('Pass the path to the Breezer executable');
const fixtures = {
  article: '<article><h1>Field notes</h1>' + '<p>On the last ferry the sky turned amber and the harbour fell quiet.</p>'.repeat(100) + '</article>',
  gallery: '<main style="display:grid;grid-template-columns:repeat(4,1fr)">' +
    Array.from({length: 12}, (_, i) => `<img width="240" height="150" src="/photo/${i}">`).join('') + '</main>',
  table: '<table>' + Array.from({length: 1000}, (_, i) =>
    `<tr><td>Order ${i}</td><td>In transit</td><td>${i * 17}</td><td>December</td></tr>`).join('') + '</table>',
  list: `<main></main><script>
    const entries = Array.from({length: 500}, (_, i) => (i * 133) % 503);
    document.querySelector('main').innerHTML = entries.sort((a,b) => a-b)
      .map(n => '<section><b>Record ' + n + '</b> · Ready for review</section>').join('');
  </script>`,
};
const photos = workloads ? await Promise.all(['coast', 'fjord', 'amber'].map(name =>
  readFile(new URL('../site/shots/' + name + '.webp', import.meta.url)))) : [];
const server = createServer((req, res) => {
  if (workloads) {
    res.setHeader('Cache-Control', 'no-store');
    const [, kind, index] = req.url.split('/');
    if (kind === 'photo') {
      res.setHeader('Content-Type', 'image/webp');
      res.end(photos[Number(index) % photos.length]);
      return;
    }
    if (Object.hasOwn(fixtures, kind)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Page fixture</title>' + fixtures[kind]);
      return;
    }
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>Paint fixture</title><h1>Breezer</h1><p>A local page without external requests.</p>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
try {
  const rounds = workloads ? browsers.length : 5;
  for (let round = 0; round < rounds; round++) {
    const order = workloads ? browsers.slice(round).concat(browsers.slice(0, round))
      : round % 2 ? [...browsers].reverse() : browsers;
    for (const executablePath of order) {
      await measure(executablePath, round);
    }
  }
} finally { server.close(); }

async function measure(executablePath, round) {
  const context = await chromium.launchPersistentContext('', {
    executablePath, headless: false, chromiumSandbox: true, ignoreDefaultArgs: ['--disable-extensions'],
  });
  try {
    const base = await context.newPage();
    await base.goto(url);
    const session = await context.newCDPSession(base);
    const windowId = async targetId => (await session.send('Browser.getWindowForTarget', {targetId})).windowId;
    const original = await windowId((await session.send('Target.getTargetInfo')).targetInfo.targetId);
    await wait(10000);
    if (workloads) {
      const results = Object.fromEntries(Object.keys(fixtures).map(key => [key, []]));
      const keys = Object.keys(fixtures);
      for (let cycle = 0; cycle < 5; cycle++) {
        for (let j = 0; j < keys.length; j++) {
          const key = keys[(j + cycle + round) % keys.length];
          const target = url + '/' + key + '/' + round + '/' + cycle;
          const start = performance.timeOrigin + performance.now();
          const [page] = await Promise.all([
            context.waitForEvent('page', p => p.url() === target),
            session.send('Target.createTarget', {url: target}),
          ]);
          await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length);
          const paint = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime);
          const valid = await page.evaluate(kind => {
            const selector = {article:'article p', gallery:'img', table:'tr', list:'section'}[kind];
            return document.querySelectorAll(selector).length === {article:100, gallery:12, table:1000, list:500}[kind];
          }, key);
          if (!valid || paint <= start) throw Error('Invalid observation for ' + key);
          results[key].push(Math.round((paint - start) * 10) / 10);
          await page.close();
          await wait(250);
        }
      }
      console.log(JSON.stringify({browser: basename(executablePath), round, results}));
      return;
    }
    for (const newWindow of [false, true]) {
      const samples = [];
      for (let i = 0; i < 5; i++) {
        const target = url + '/' + round + '-' + newWindow + '-' + i;
        const start = performance.timeOrigin + performance.now();
        const [page, {targetId}] = await Promise.all([
          context.waitForEvent('page', p => p.url() === target),
          session.send('Target.createTarget', {url: target, newWindow}),
        ]);
        if ((await windowId(targetId) !== original) !== newWindow) throw Error('Unexpected window');
        await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length);
        const paint = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime);
        samples.push(Math.round((paint-start)*10)/10);
        await page.close();
        await wait(500);
      }
      console.log(JSON.stringify({browser: basename(executablePath), round, newWindow, samples, median: median(samples)}));
    }
  } finally { await context.close(); }
}
