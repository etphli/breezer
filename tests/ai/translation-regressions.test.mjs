// Regressions from the fourth review: stale popup settings, closed page ports,
// and the page script's visibility, revalidation, traversal and restore rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { TRANSLATION_KEY, updateTranslationPreferences } from '../../features/ai/extension/translation-provider.js';
import { installTranslation } from '../../features/ai/extension/translation-background.js';
let chromium;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch {}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
const event = () => {
  const listeners = new Set();
  return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), fire: (...args) => { for (const fn of [...listeners]) fn(...args); } };
};
function port(name, url) {
  let disconnected = false;
  return {
    name, sender: { id: 'test', url }, onMessage: event(), onDisconnect: event(), messages: [],
    disconnect() { if (!disconnected) { disconnected = true; this.onDisconnect.fire(); } },
    postMessage(message) {
      if (disconnected) throw new Error('Attempting to use a disconnected port object');
      this.messages.push(message);
    },
  };
}
const languages = [{ code: 'es', name: 'Spanish', targets: ['en'] }, { code: 'en', name: 'English', targets: ['es'] }];
const start = { type: 'start', source: 'es', target: 'en', consent: true };

function harness(initial) {
  const data = { [TRANSLATION_KEY]: initial };
  const page = port('breezer-translation-page');
  const getURL = file => 'chrome-extension://test/' + file;
  const api = {
    runtime: { id: 'test', getURL, onConnect: event() },
    tabs: { async get() { return { id: 7, incognito: false, url: 'https://docs.example.org/read', title: 'Doc' }; }, connect() { return page; } },
    scripting: { async executeScript() { return [{ documentId: 'doc' }]; } },
    storage: { local: { async get(k) { return { [k]: structuredClone(data[k]) }; }, async set(v) { Object.assign(data, structuredClone(v)); } } },
    permissions: { async contains() { return true; } },
  };
  const requests = [];
  const fetcher = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: options.body && JSON.parse(options.body) });
    return Response.json(url.endsWith('/languages') ? languages : { translatedText: ['Hello'] });
  };
  installTranslation(api);
  const ui = port('breezer-translation-ui', getURL('translation.html?tab=7'));
  api.runtime.onConnect.fire(ui);
  return { api, data, page, ui, requests, restore: () => { globalThis.fetch = fetcher; } };
}

test('an open popup never writes back a removed key or a provider Settings changed', async t => {
  {
    const h = harness({ provider: 'hosted', apiKey: 'old-key' });
    t.after(h.restore);
    await settle();
    h.ui.onMessage.fire({ type: 'languages' }); await settle();
    // Settings removes the key, keeping the provider.
    h.data[TRANSLATION_KEY] = { provider: 'hosted', source: 'auto', target: 'en', dynamic: false, apiKey: '' };
    h.ui.onMessage.fire(start); await settle();
    assert.equal(h.data[TRANSLATION_KEY].apiKey, '');
    assert.equal(h.data[TRANSLATION_KEY].target, 'en');
    h.page.onMessage.fire({ type: 'batch', id: 1, texts: ['Hola'] }); await settle();
    assert.equal(h.requests.some(r => r.body?.api_key === 'old-key'), false);
    h.restore();
  }
  {
    const h = harness({ provider: 'hosted', apiKey: 'hosted-key' });
    t.after(h.restore);
    await settle();
    h.ui.onMessage.fire({ type: 'languages' }); await settle();
    h.data[TRANSLATION_KEY] = { provider: 'local', apiKey: '' };
    h.ui.onMessage.fire(start); await settle();
    assert.deepEqual(h.data[TRANSLATION_KEY], { provider: 'local', apiKey: '' });
    assert.equal(h.page.messages.some(m => m.type === 'start'), false);
    assert.equal(h.ui.messages.at(-1).unavailable, true);
    assert.match(h.ui.messages.at(-1).message, /settings changed/i);
    h.restore();
  }
});

test('a key removed in Settings while a popup starts is never written back', async t => {
  const queue = [];
  let held = Promise.resolve();
  const locks = { request: (_name, fn) => { const run = held.then(fn); held = run.catch(() => {}); return run; } };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  t.after(() => original ? Object.defineProperty(globalThis, 'navigator', original) : delete globalThis.navigator);
  const h = harness({ provider: 'hosted', apiKey: 'old-key' });
  t.after(h.restore);
  await settle();
  h.ui.onMessage.fire({ type: 'languages' }); await settle();
  // Settings removes the key at the moment the popup reads the record to save its choices.
  const get = h.api.storage.local.get;
  let removal;
  h.api.storage.local.get = async key => {
    const value = await get(key);
    if (!removal) removal = updateTranslationPreferences(h.api, current => ({ ...current, apiKey: '' }));
    return value;
  };
  h.ui.onMessage.fire(start); await settle();
  await removal; await settle();
  assert.equal(h.data[TRANSLATION_KEY].apiKey, '');
  assert.equal(h.data[TRANSLATION_KEY].target, 'en');
});

test('a closed page port makes the popup unavailable and retries never hang', async t => {
  const h = harness({ provider: 'local', apiKey: '' });
  t.after(h.restore);
  await settle();
  h.ui.onMessage.fire({ type: 'languages' }); await settle();
  h.page.disconnect();
  assert.equal(h.ui.messages.at(-1).unavailable, true);
  for (let i = 0; i < 2; i++) {
    const count = h.ui.messages.length;
    h.ui.onMessage.fire(start); await settle();
    assert.equal(h.ui.messages.length, count + 1, 'each retry gets an answer');
    assert.equal(h.ui.messages.at(-1).unavailable, true);
    assert.doesNotMatch(h.ui.messages.at(-1).message, /disconnected port/);
  }
});

test('a failed start message resets the run so the next attempt is answered', async t => {
  const h = harness({ provider: 'local', apiKey: '' });
  t.after(h.restore);
  await settle();
  h.ui.onMessage.fire({ type: 'languages' }); await settle();
  h.page.postMessage = () => { throw new Error('Attempting to use a disconnected port object'); };
  h.ui.onMessage.fire(start); await settle();
  assert.equal(h.ui.messages.at(-1).unavailable, true);
  const count = h.ui.messages.length;
  h.ui.onMessage.fire(start); await settle();
  assert.equal(h.ui.messages.length, count + 1);
});

const browserSkip = !chromium && 'Playwright not installed';
test('page script: visibility, revalidation, traversal, debounce and restore', { skip: browserSkip, timeout: 60000 }, async t => {
  const source = await readFile(new URL('../../features/ai/extension/translation-content.js', import.meta.url), 'utf8');
  const browser = await chromium.launch({ channel: 'chromium', args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  // localhost is a secure context; any other plain http origin is not.
  async function fixture(html, origin = 'http://localhost:44125/') {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html>' + html })
      : route.abort());
    await page.goto(origin);
    await page.evaluate(() => {
      const event = () => {
        const listeners = new Set();
        return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), fire: value => [...listeners].forEach(fn => fn(value)) };
      };
      const connect = event();
      window.chrome.runtime = { onConnect: connect };
      window.messages = [];
      window.port = {
        name: 'breezer-translation-page', onMessage: event(), onDisconnect: event(),
        disconnect() { this.onDisconnect.fire(); }, postMessage(message) { window.messages.push(message); },
      };
      window.send = (type, dynamic = false) => window.port.onMessage.fire({ type, dynamic });
      window.batches = () => window.messages.filter(m => m.type === 'batch');
      window.reply = i => { const b = window.batches()[i]; window.port.onMessage.fire({ id: b.id, texts: b.texts.map(text => 'T:' + text) }); };
      window.connectPage = () => connect.fire(window.port);
    });
    await page.addScriptTag({ content: source });
    await page.evaluate(() => window.connectPage());
    return page;
  }
  const batch = (p, n = 1) => p.waitForFunction(n => window.batches().length >= n, n);
  const done = (p, n = 1) => p.waitForFunction(n => window.messages.filter(m => m.state === 'done').length >= n, n);

  await t.test('a non-secure http page can send a batch', async () => {
    const p = await fixture('<p>Plain http fixture</p>', 'http://breezer-fixture.test/');
    assert.equal(await p.evaluate(() => isSecureContext), false);
    await p.evaluate(() => window.send('start'));
    await batch(p);
    assert.deepEqual(await p.evaluate(() => window.batches()[0].texts), ['Plain http fixture']);
    await p.close();
  });

  await t.test('hidden text is withheld and display:contents text is sent', async () => {
    const p = await fixture('<p>Normal fixture</p><p style="opacity:0">Transparent fixture</p><div style="content-visibility:hidden"><p>Hidden subtree fixture</p></div><span style="display:contents">Visible boxless fixture</span><details><summary>Visible summary</summary><p>Closed details fixture</p>Direct closed details fixture</details>');
    await p.evaluate(() => window.send('start'));
    await batch(p);
    const texts = await p.evaluate(() => window.batches()[0].texts);
    assert.deepEqual(texts.sort(), ['Normal fixture', 'Visible boxless fixture', 'Visible summary']);
    await p.close();
  });

  await t.test('queued parts of a node that becomes translate="no" are not sent', async () => {
    const p = await fixture('<p id="long"></p>');
    await p.evaluate(() => {
      document.querySelector('#long').textContent = 'Public first part '.repeat(230) + 'Second part withheld by changed page settings.';
      window.send('start');
    });
    await batch(p);
    await p.evaluate(() => { document.querySelector('#long').setAttribute('translate', 'no'); window.reply(0); });
    await done(p);
    const texts = await p.evaluate(() => window.batches().flatMap(b => b.texts).join(' '));
    assert.doesNotMatch(texts, /Second part withheld/);
    await p.close();
  });

  await t.test('removing the traversal cursor mid-batch still translates the rest of the page', async () => {
    const p = await fixture(Array.from({ length: 64 }, (_, i) => `<p id="p${i}">Paragraph ${i}</p>`).join(''));
    await p.evaluate(() => window.send('start'));
    await batch(p);
    await p.evaluate(() => { document.querySelector('#p32').remove(); window.reply(0); });
    await batch(p, 2);
    const second = await p.evaluate(() => window.batches()[1].texts);
    assert.equal(second.some(text => text.startsWith('T:')), false, 'translated text is not sent again');
    assert.ok(second.includes('Paragraph 63'));
    await p.evaluate(() => window.reply(1));
    await done(p);
    assert.equal(await p.locator('#p63').textContent(), 'T:Paragraph 63');
    await p.close();
  });

  await t.test('restore reaches a node that was detached during a scan and reattached', async () => {
    const p = await fixture('<p id="recycled">Original fixture</p>');
    await p.evaluate(() => window.send('start', true));
    await batch(p);
    await p.evaluate(() => window.reply(0));
    await done(p);
    await p.evaluate(() => { window.detached = document.querySelector('#recycled'); window.detached.remove(); });
    await done(p, 2);
    await p.evaluate(() => { document.body.append(window.detached); window.send('restore'); });
    assert.equal(await p.locator('#recycled').textContent(), 'Original fixture');
    await p.close();
  });

  await t.test('a fast ticker cannot starve dynamic translation', async () => {
    const p = await fixture('<p id="steady">Static article fixture</p><div id="clock" translate="no">Ticker</div>');
    await p.evaluate(() => {
      const clock = document.querySelector('#clock');
      window.tick = setInterval(() => { clock.firstChild.data = String(Date.now()); }, 50);
      window.send('start', true);
    });
    await p.waitForTimeout(850);
    const count = await p.evaluate(() => { clearInterval(window.tick); return window.batches().length; });
    assert.equal(count, 1);
    await p.close();
  });
});
