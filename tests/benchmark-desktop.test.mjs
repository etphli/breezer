import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopResults } from '../script/summarize_desktop.mjs';
import { pinnedPage } from '../script/benchmark_pinned_tabs.mjs';

test('pin measurements stay separate from animation frames and require every transition', () => {
  const entry = (label, ms) => ({
    label, name: 'Breezer', version: '1.4.1', product: 'Chrome', windowMs: 400,
    pinnedTabs: { samples: Array(40).fill(ms), mutations: 0 },
  });
  const a = entry('a', 6), b = entry('b', 4);
  const { metrics } = desktopResults([a, b]);
  assert.equal(metrics.pinSelectionMs.leader, 'b');
  assert.equal(metrics.pinSelectionMs.results.a.count, 40);
  assert.equal(metrics.switchMs, undefined);
  assert.match(pinnedPage('/Revised'), /<title>Revised<\/title>/);
  assert.equal(pinnedPage('/<anything>'), '');
  a.pinnedTabs.samples.pop();
  assert.throws(() => desktopResults([a, b]));
});

function sample(label, ms) {
  const page = { paintMs: ms, loadMs: ms + 10 };
  return {
    label, name: 'Browser', version: '1.0', product: 'Browser/1', viewport: [1280, 800, 2], windowMs: ms,
    events: Array.from({ length: 5 }, () => ({ open: page, nav: page, switches: [ms, ms] })),
    pages: Object.fromEntries(['article', 'table', 'gallery', 'list'].map(key => [key, [page, page, page]])),
    speedometer: { values: Array(10).fill(ms), mean: ms },
  };
}

test('desktop comparisons pool timings, rank lower latency and higher throughput, and leave ties open', () => {
  const a = sample('a', 2), b = sample('b', 5);
  const { metrics } = desktopResults([a, b, sample('b', 3), sample('a', 4)]);
  assert.equal(metrics.windowMs.results.a.median, 3);
  assert.equal(metrics.windowMs.leader, 'a');
  assert.equal(metrics['open.paintMs'].results.b.count, 10);
  assert.equal(metrics['gallery.loadMs'].results.b.count, 6);
  assert.equal(metrics.speedometer.leader, 'b');
  assert.equal(metrics.speedometer.results.b.count, 2);
  assert.equal(desktopResults([a, sample('b', 2)]).metrics.windowMs.leader, null);
});

test('Speedometer phase times favor lower values and remain optional in old reports', () => {
  const a = sample('a', 20), b = sample('b', 25);
  a.speedometer.phaseMs = { Sync: 550, Async: 200 };
  const old = desktopResults([a, b]).metrics;
  assert.equal(old['speedometer.SyncMs'].leader, null);
  assert.equal(old.speedometer.leader, 'b');
  b.speedometer.phaseMs = { Sync: 450, Async: 230 };
  const { metrics } = desktopResults([a, b]);
  assert.equal(metrics['speedometer.SyncMs'].leader, 'b');
  assert.equal(metrics['speedometer.AsyncMs'].leader, 'a');
  assert.equal(metrics.speedometer.higher, true);
  delete b.speedometer.phaseMs.Async;
  assert.throws(() => desktopResults([a, b]), /Invalid sample/);
});

test('missing visibility transitions, scores or unbalanced samples never declare a winner', () => {
  const a = sample('a', 2), b = sample('b', 8);
  b.events[0].switches = null;
  delete a.speedometer;
  a.repeated = [a.events[0].nav];
  const { metrics } = desktopResults([a, b]);
  assert.equal(metrics.switchMs.results.b.missing, 2);
  assert.equal(metrics.switchMs.results.b.count, 8);
  assert.equal(metrics.switchMs.leader, null);
  assert.equal(metrics.speedometer.leader, null);
  assert.equal(metrics['repeated.paintMs'].leader, null);
  assert.equal(metrics['nav.paintMs'].results.a.count, 5);
  assert.equal(desktopResults([a, b, a]).metrics.windowMs.leader, null);
});

test('mixed versions and invalid measurements stop aggregation', () => {
  const a = sample('a', 2);
  assert.throws(() => desktopResults([a, { ...a, version: '2' }]), /version/);
  assert.throws(() => desktopResults([{ ...a, windowMs: -1 }]), /Invalid sample/);
});

test('both paint runners serve the same no-store workloads and all gallery photos', async () => {
  const { sitePaintHandler } = await import('../script/site_paint_fixtures.mjs');
  const serve = await sitePaintHandler();
  const fetchFixture = url => {
    const headers = {};
    let content;
    const handled = serve({ url }, {
      setHeader(key, value) { headers[key] = value; },
      end(value) { content = value; },
    });
    assert.equal(headers['Cache-Control'], 'no-store');
    return { handled, content, type: headers['Content-Type'] };
  };
  assert.equal(fetchFixture('/anchor').handled, false);
  assert.equal(fetchFixture('/article/1').content.match(/<p>/g).length, 100);
  assert.equal(fetchFixture('/table/1').content.match(/<tr>/g).length, 1000);
  assert.match(fetchFixture('/list/1').content, /length: 500/);
  const photos = [...fetchFixture('/gallery/1').content.matchAll(/src="([^"]+)"/g)];
  assert.equal(photos.length, 12);
  for (const [, url] of photos) {
    const { content, type } = fetchFixture(url);
    assert.equal(type, 'image/webp');
    assert.equal(content.toString('ascii', 8, 12), 'WEBP');
  }
});
