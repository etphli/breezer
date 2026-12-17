import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';

const suite = browserSuite();
async function open(t, mode = '') {
  const context = await (await suite.browser()).newContext();
  const page = await context.newPage();
  const errors = collectErrors(page);
  const url = await suite.base() + '/report-problem.html';
  page.on('request', request => {
    if (request.resourceType() === 'media' && request.url().startsWith('blob:' + new URL(url).origin + '/')) return;
    if (!['document', 'stylesheet', 'script', 'image'].includes(request.resourceType()) ||
        !request.url().startsWith(new URL(url).origin + '/')) errors.push(request.url());
  });
  t.after(() => assert.deepEqual(errors, []));
  await page.context().addInitScript(mode => {
    window.chrome ??= {};
    window.samples = 0;
    window.requests = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { window.revoked = url; revoke(url); };
    // Never invoke the native picker or read a real display in these tests.
    navigator.mediaDevices.getDisplayMedia = async options => {
      requests.push(options);
      if (mode === 'deny') throw new DOMException('private reason', 'NotAllowedError');
      if (mode === 'pending') await new Promise(resolve => { window.choose = resolve; });
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(15);
      window.track = stream.getVideoTracks()[0];
      let frame = window.frames = 0;
      const timer = setInterval(() => {
        if (!stream.active) return clearInterval(timer);
        ctx.fillStyle = ++frame % 2 ? 'green' : 'blue';
        ctx.fillRect(0, 0, 300, 150);
        window.frames = frame;
      }, 40);
      return stream;
    };
    chrome.extension = { inIncognitoContext: mode === 'private' };
    chrome.windows = { getCurrent: async () => ({ id: 928471, focused: mode !== "unfocused" }) };
    chrome.breezerPrivate = { async getBrowserStats() {
      window.samples++;
      if (mode === 'slow') await new Promise(resolve => { window.finish = resolve; });
      if (mode === 'failure') throw Error('sensitive error');
      return {
        totalTabCount: 17, windowTabCount: 4, systemMemory: { availableBytes: 1048576 },
        browserMemory: { footprintBytes: 2097152, sampleComplete: true },
        tabs: [{ title: 'secret title', url: 'https://private.invalid/', rendererProcessIds: [] }],
        rendererProcesses: [],
      };
    } };
    navigator.clipboard.writeText = async text => { window.copied = text; };
  }, mode);
  await page.goto(url);
  page.setDefaultTimeout(4000);
  return page;
}

test('local reports only sample with consent and export exactly the visible preview', { skip }, async t => {
  const page = await open(t);
  assert.equal(await page.locator('#copy').isDisabled(), true);
  await page.selectOption('#category', 'Performance problem');
  await page.fill('#description', 'Switching spaces stalls for a second.\ntoken=hidden');
  assert.deepEqual(await page.evaluate(() => [samples, localStorage.length, window.copied]), [0, 0, undefined]);
  await page.check('#include');
  await page.getByText(/Browser memory: 2 MiB/).waitFor();
  const preview = await page.textContent('#preview');
  assert.match(preview, /Performance problem.*\[redacted\].*Regular tabs: 17/s);
  assert.doesNotMatch(preview, /secret title|private.invalid|hidden/);
  await captureScreenshot(page, { path: evidenceDir() + '/report-problem.png', fullPage: true });
  await page.click('#copy');
  assert.equal(await page.evaluate(() => window.copied), preview);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.equal(await readFile(await file.path(), 'utf8'), preview);
  await page.uncheck('#include');
  assert.doesNotMatch(await page.textContent('#preview'), /Diagnostics/);
  assert.equal(await page.evaluate(() => samples), 1);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.fill('#description', 'a'.repeat(500));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('blocking across tabs discards pending results and survives reload', { skip }, async t => {
  const page = await open(t, 'slow');
  const other = await page.context().newPage();
  await other.goto(page.url());
  await page.check('#include');
  await page.waitForFunction(() => window.finish);
  await other.check('#block');
  await page.waitForFunction(() => document.querySelector('#include').disabled);
  await page.evaluate(() => window.finish());
  assert.doesNotMatch(await page.textContent('#preview'), /Diagnostics/);
  await page.reload();
  assert.ok(await page.isDisabled('#include'));
  await page.uncheck('#block');
  assert.equal(await page.isChecked('#include'), false);
  assert.equal(await page.evaluate(() => samples), 0);
});

test('only an explicit save retains a draft and expired drafts are purged', { skip }, async t => {
  const page = await open(t, 'failure');
  await page.fill('#description', 'An idea');
  await page.selectOption('#category', 'Idea');
  await page.check('#include');
  await page.getByText(/Browser statistics unavailable/).waitFor();
  assert.doesNotMatch(await page.textContent('#preview'), /sensitive error/);
  await page.click('#save');
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('breezer.report.draft')));
  assert.deepEqual(Object.keys(draft).sort(), ['category', 'description', 'expires']);
  assert.ok(Math.abs(draft.expires - Date.now() - 604800000) < 5000);
  await page.reload();
  assert.equal(await page.inputValue('#description'), 'An idea');
  assert.equal(await page.inputValue('#category'), 'Idea');
  assert.equal(await page.isChecked('#include'), false);
  await page.click('#clear');
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await page.evaluate(draft => localStorage.setItem('breezer.report.draft',
    JSON.stringify({ ...draft, expires: Date.now() - 1 })), draft);
  await page.reload();
  assert.equal(await page.inputValue('#description'), '');
  assert.equal(await page.evaluate(() => localStorage.length), 0);
});

test('private windows allow text reports only', { skip }, async t => {
  const page = await open(t, 'private');
  await page.fill('#description', 'Private');
  for (const id of ['include', 'block', 'save', 'record']) assert.ok(await page.isDisabled('#' + id));
  assert.equal(await page.isDisabled('#copy'), false);
  assert.equal(await page.evaluate(() => localStorage.length), 0);
});

async function startClip(page) {
  await page.click('#record');
  await page.waitForSelector('#stop');
  await page.waitForFunction(() => window.frames >= 6);
}

test('only explicit actions record, preview and download a silent local clip', { skip }, async t => {
  const page = await open(t);
  const files = [];
  page.on('download', file => files.push(file));
  await page.evaluate(() => document.querySelector('#record').click());
  assert.equal(await page.evaluate(() => requests.length), 0);
  await startClip(page);
  assert.deepEqual(await page.evaluate(() => [requests.length, requests[0].audio, samples]), [1, false, 0]);
  assert.match(await page.title(), /Recording/);
  await captureScreenshot(page, { path: evidenceDir() + '/report-recording.png', fullPage: true });
  await page.click('#stop');
  await page.waitForSelector('#play');
  assert.equal(await page.evaluate(() => track.readyState), 'ended');
  assert.equal(await page.getAttribute('#clip', 'src'), null);
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await page.click('#play');
  await page.waitForFunction(() => document.querySelector('#clip').videoWidth === 300);
  const url = await page.getAttribute('#clip', 'src');
  await page.fill('#description', 'Test clip');
  await page.click('#save');
  assert.deepEqual(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('breezer.report.draft')))),
    ['category', 'description', 'expires']);
  assert.doesNotMatch(await page.textContent('#preview'), /blob:|webm/);
  assert.equal(files.length, 0);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  assert.equal(file.suggestedFilename(), 'breezer-report.webm');
  assert.equal((await readFile(await file.path())).readUInt32BE(), 0x1a45dfa3);
  await page.click('#discard');
  assert.equal(await page.getAttribute('#clip', 'src'), null);
  assert.ok(await page.isVisible('#record'));
  assert.equal(await page.evaluate(() => window.revoked), url);
});

test('revocation, hiding, blocking and leaving discard live capture', { skip }, async t => {
  const page = await open(t);
  for (const reason of ['ended', 'hidden', 'block', 'clear', 'pagehide']) {
    await startClip(page);
    if (reason === 'block' || reason === 'clear') await page.click('#' + reason);
    else if (reason === 'hidden') await hideReport(page);
    else await page.evaluate(reason => {
      if (reason === 'ended') track.dispatchEvent(new Event('ended'));
      if (reason === 'pagehide') window.dispatchEvent(new PageTransitionEvent('pagehide'));
    }, reason);
    assert.equal(await page.evaluate(() => track.readyState), 'ended');
    assert.ok(await page.isHidden('#download'));
    assert.ok(await page.isVisible('#record'));
    if (reason === 'block') {
      assert.ok(await page.isDisabled('#record'));
      await page.uncheck('#block');
    }
  }
});

test('late picker results are released and denied requests can retry', { skip }, async t => {
  const page = await open(t, 'pending');
  await page.click('#record');
  await page.click('#discard');
  await page.evaluate(() => window.choose());
  await page.waitForFunction(() => window.track?.readyState === 'ended');
  assert.ok(await page.isHidden('#stop'));
  const denied = await open(t, 'deny');
  await denied.click('#record');
  await denied.getByText(/canceled or blocked/).waitFor();
  assert.ok(await denied.isEnabled('#record'));
  assert.ok(await denied.isHidden('#download'));
});

test('the time limit stops sharing and keeps the clip for review', { skip }, async t => {
  const page = await open(t);
  await startClip(page);
  await page.evaluate(() => {
    const now = performance.now();
    performance.now = () => now + 30001;
  });
  await page.waitForSelector('#play');
  assert.equal(await page.evaluate(() => track.readyState), 'ended');
  await page.setViewportSize({ width: 320, height: 680 });
  await page.click('#play');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.click('#clear');
  assert.ok(await page.isHidden('#download'));
});

async function hideReport(page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
}

test('focus is coarse and a separate opt-in adds measured report timer delays to export', { skip }, async t => {
  const page = await open(t);
  assert.ok(await page.isHidden('#measure'));
  await page.check('#include');
  await page.getByText(/Window focus: Focused/).waitFor();
  const snapshot = await page.textContent('#preview');
  assert.match(snapshot, /Keyboard focus: On report page/);
  assert.doesNotMatch(snapshot, /928471|Include diagnostics|private.invalid|secret title|responsiveness/);
  await page.evaluate(() => document.querySelector('#measure').click());
  assert.equal(await page.textContent('#timingStatus'), '');
  await page.click('#measure');
  assert.ok(await page.isDisabled('#export'));
  assert.ok(await page.isDisabled('#copy'));
  // Stall this disposable renderer long enough to miss a 50 ms deadline.
  await page.evaluate(() => {
    const end = performance.now() + 160;
    while (performance.now() < end) {}
  });
  await page.getByText(/Measurement added/).waitFor();
  const preview = await page.textContent('#preview');
  assert.match(preview, /Report page responsiveness\n\d+ timer samples over \d+ ms/);
  const [, average, maximum] = preview.match(/Timer delay: ([\d.]+) ms average, ([\d.]+) ms maximum/);
  assert.ok(Number(maximum) >= 100 && Number(average) > 0);
  assert.deepEqual(await page.evaluate(() => [samples, localStorage.length]), [1, 0]);
  await captureScreenshot(page, { path: evidenceDir() + '/report-timing.png', fullPage: true });
  await page.click('#copy');
  assert.equal(await page.evaluate(() => window.copied), preview);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.equal(await readFile(await file.path(), 'utf8'), preview);
  await hideReport(page);
  assert.equal(await page.textContent('#preview'), snapshot);
});

test('cancellation, revocation, hiding and cross-tab blocking forget timers', { skip }, async t => {
  const page = await open(t, 'unfocused');
  await page.evaluate(() => { document.hasFocus = () => false; });
  await page.check('#include');
  await page.getByText(/Window focus: Unfocused/).waitFor();
  assert.match(await page.textContent('#preview'), /Keyboard focus: Outside report page/);
  const other = await page.context().newPage();
  await other.goto(page.url());
  for (const reason of ['measure', 'hidden', 'include', 'clear', 'block']) {
    await page.check('#include');
    await page.click('#measure');
    assert.equal(await page.textContent('#measure'), 'Cancel measurement');
    if (reason === 'hidden') await hideReport(page);
    else if (reason === 'block') {
      await other.check('#block');
      await page.waitForFunction(() => document.querySelector('#include').disabled);
    } else await page.click('#' + reason);
    assert.equal(await page.textContent('#measure'), 'Measure responsiveness');
    assert.equal(await page.textContent('#timingStatus'), '');
    assert.doesNotMatch(await page.textContent('#preview'), /responsiveness/);
  }
  assert.ok(await page.isHidden('#measure'));
});
