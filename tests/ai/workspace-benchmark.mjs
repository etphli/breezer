// Alternate versions and order on every pair. Measure DOM readiness and synchronous activation work.
import { resolve, extname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { seed, installFixture } from './workspace-browser-fixture.mjs';
if (!process.argv[2]) throw Error('Pass an unpacked release root, then a tab count and optionally pins');
const runs = Number(process.env.RUNS ?? 12);
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('RUNS must be a positive integer');
// Collect heap samples separately so GC does not influence the latency measurements.
const profile = process.argv.includes('--profile');
const browser = await chromium.launch();
const heap = [[], []], work = [[], []];
const samples = [[], []],
  switches = [[], []],
  bytes = [new Map(), new Map()];
const roots = [process.argv[2], '.'].map((x) => resolve(x, 'features/ai/extension'));
const server = createServer(async (req, res) => {
  const [, id, name] = req.url.split('/');
  try {
    if (!/^[01]$/.test(id) || !/^\w[\w.-]+$/.test(name)) throw Error();
    const body = await readFile(resolve(roots[id], name));
    bytes[id].set(name, body.length);
    res.setHeader(
      'Content-Type',
      { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png' }[
        extname(name)
      ],
    );
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const data = seed(),
  size = Number(process.argv[3] || 500),
  pins = process.argv[4] === 'pins';
data.tabs = Array.from({ length: size }, (_, i) => ({
  id: i + 1,
  index: i,
  windowId: 7,
  active: i === 0,
  pinned: pins,
  status: 'complete',
  title: 'Document ' + i,
  url: 'https://example.com/' + i,
}));
const store = data.local['workspace.v1'];
store.favorites = [];
store.spaces[0].pinned = pins
  ? data.tabs.map((t) => ({ kind: 'entry', id: 'e' + t.id, url: t.url, title: t.title }))
  : [];
data.local['workspace.members.v1'].tabs = pins
  ? {}
  : Object.fromEntries(data.tabs.map((t) => [t.id, { s: 'space-work', u: t.url, k: 'S1' }]));
const stats = (xs) => {
  if (!xs.length) return null;
  xs.sort((a, b) => a - b);
  return {
    n: xs.length,
    median: xs[Math.ceil(xs.length * 0.5) - 1],
    p99: xs.length >= 100 ? xs[Math.ceil(xs.length * 0.99) - 1] : null,
  };
};
try {
  const page = await browser.newPage({ viewport: { width: 245, height: 820 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e));
  const cdp = await page.context().newCDPSession(page);
  if (profile) await cdp.send('Performance.enable');
  await page.addInitScript({
    content: `
localStorage.clear();sessionStorage.clear();
(${installFixture})(${JSON.stringify({ seed: data, bridge: true })});
chrome.runtime.connect=()=>({onMessage:{addListener(){}},onDisconnect:{addListener(){}},postMessage(){window.checked=true},disconnect(){}});
const obs=new MutationObserver(()=>{if(document.querySelector('#sidebar:not([hidden])')){window.readyAt=performance.now();obs.disconnect()}});
obs.observe(document,{attributes:true,attributeFilter:['hidden'],subtree:true});
`,
  });
  for (let i = -4; i < runs; i++) {
    for (const id of i % 2 ? [1, 0] : [0, 1]) {
      await page.goto(
        'http://127.0.0.1:' + server.address().port + '/' + id + '/workspace.html#/sidebar?w=7',
      );
      await page.waitForFunction(() => window.checked && window.readyAt, undefined, { timeout: 5000 });
      if (errors.length) throw errors[0];
      if (profile) {
        const { metrics } = await cdp.send('Performance.getMetrics');
        await cdp.send('HeapProfiler.collectGarbage');
        const { usedSize } = await cdp.send('Runtime.getHeapUsage');
        if (i >= 0) {
          const timings = Object.fromEntries(metrics.map(m => [m.name, m.value]));
          work[id].push(1000 * (timings.ScriptDuration + timings.LayoutDuration + timings.RecalcStyleDuration));
          heap[id].push(usedSize);
        }
      }
      const result = await page.evaluate(
        ({ pins, size }) => {
          if (document.querySelectorAll((pins ? '#pinned' : '#today') + ' > .row').length !== size)
            throw Error('count');
          const times = [];
          if (!pins)
            for (let j = 0; j < 10; j++) {
              const info = { tabId: j % 2 ? 1 : 2, windowId: 7 },
                t = performance.now();
              for (const f of fx.listeners['tabs.onActivated']) f(info);
              times.push(performance.now() - t);
            }
          return { readyAt, times };
        },
        { pins, size },
      );
      if (i >= 0) {
        samples[id].push(result.readyAt);
        switches[id].push(...result.times);
      }
    }
  }
  for (const id of [0, 1])
    console.log(
      JSON.stringify({
        version: id ? 'working' : 'release',
        pins,
        size,
        sidebarMs: stats(samples[id]),
        activationMs: stats(switches[id]),
        ...(profile && { retainedJsBytes: stats(heap[id]), scriptLayoutStyleMs: stats(work[id]) }),
        resourceBytes: [...bytes[id].values()].reduce((a, b) => a + b, 0),
      }),
    );
} finally {
  await browser.close();
  server.close();
}
