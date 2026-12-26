// Run from the checkout with the tests/ai Playwright dependency installed.
import { chromium } from '../tests/ai/node_modules/playwright/index.mjs';
import { fixtures, sitePaintHandler } from './site_paint_fixtures.mjs';
import { basename } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const workloads = process.argv[2] === '--workloads';
const browsers = process.argv.slice(workloads ? 3 : 2);
if (!browsers.length) throw Error('Pass the path to the Breezer executable');
const serve = workloads && await sitePaintHandler();
const server = createServer((req, res) => {
  if (serve && serve(req, res)) return;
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
