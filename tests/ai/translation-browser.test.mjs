import { captureScreenshot } from './browser-test-utils.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delayFor } from 'node:timers/promises';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
let chromium;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch {}

const fixture = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Cuaderno de viaje</title><style>
body{max-width:760px;margin:60px auto;font:18px/1.6 Georgia;color:#17302c;background:#eff8f4}h1{font-size:38px}input,button{padding:9px}pre{background:white;padding:12px}iframe{height:40px} .hidden{display:none}
</style></head><body><h1>Cuaderno de viaje</h1><p id="hello"> Hola <strong>mundo</strong>. </p><p id="article">La biblioteca abre por la mañana. Puedes leer junto a la ventana y escuchar los pájaros.</p><a id="link" href="/next">Continuar leyendo</a><form id="form"><label>Correo<input name="email" value="private@example.test"></label><select name="choice"><option>Original choice</option></select><button>Enviar</button></form><div contenteditable="true">Editor privado</div><p translate="no">No traducir</p><p class="notranslate">Keep me</p><p class="hidden">Hidden secret</p><pre>const password = 'excluded';</pre><iframe srcdoc="<p>Frame secret</p>"></iframe><p id="injection">Inyección</p><div id="dynamic"></div></body></html>`;
const listen = (server, port = 0, host = '127.0.0.1') => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server.address().port)); });
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const languages = [{ code: 'en', name: 'English', targets: ['es'] }, { code: 'es', name: 'Spanish', targets: ['en'] }];

test('real disposable Chromium extension: provider path, DOM identity, restore, dynamic content, failure/cancel/retry and navigation', { skip: process.env.BREEZER_TRANSLATION_LIVE ? 'Run separately from live provider acceptance' : (!chromium && 'Playwright not installed'), timeout: 120000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'breezer-translation-'));
  const evidence = process.env.BREEZER_AI_EVIDENCE || '/tmp/breezer-translation-evidence';
  await mkdir(evidence, { recursive: true });
  const requests = []; let fail = false, heldResponse, onRequest;
  const provider = createServer(async (req, res) => {
    if (req.url === '/languages') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(languages)); return; }
    if (req.method !== 'POST' || req.url !== '/translate') { res.statusCode = 404; res.end(); return; }
    let body = '';
    try { for await (const chunk of req) body += chunk; } catch { return; }
    if (!body || req.aborted) { res.statusCode = 400; res.end(); return; }
    const data = JSON.parse(body); requests.push(data); onRequest?.(data); onRequest = null;
    if (heldResponse) await heldResponse;
    res.setHeader('Content-Type', 'application/json');
    if (fail) {
      res.writeHead(429, { 'Retry-After': '5' });
      res.end('{"error":"private error"}');
      return;
    }
    res.end(JSON.stringify({ translatedText: data.q.map(text => text === 'Inyección' ? '<img src=x onerror=alert(1)>' : 'English: ' + text) }));
  });
  const server = createServer((req, res) => { res.setHeader('Content-Type', req.url === '/plain' ? 'text/plain' : 'text/html'); res.end(req.url === '/plain' ? 'Hola mundo' : fixture); });
  let context;
  t.after(async () => { await context?.close(); await close(server); if (provider.listening) await close(provider); await rm(temporary, { recursive: true, force: true }); });
  await listen(provider, 5000, 'localhost');
  const port = await listen(server);
  const extension = join(temporary, 'extension');
  await cp(resolve('features/ai/extension'), extension, { recursive: true });
  if (process.env.BREEZER_UI_BASELINE) {
    assert.match(process.env.BREEZER_UI_BASELINE, /^[0-9a-f]{7,40}$/i);
    await writeFile(join(extension, 'translation.css'), execFileSync('git', ['show', `${process.env.BREEZER_UI_BASELINE}:features/ai/extension/translation.css`]));
  }
  // Only the shipped translation subsystem runs. Fixture-only host grants replace
  // native activeTab invocation and optional permission prompts in this test.
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Breezer translation acceptance fixture', version: '1.0', permissions: ['activeTab', 'scripting', 'tabs', 'contextMenus', 'storage'], host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'], background: { service_worker: 'fixture-worker.js', type: 'module' } }));
  await writeFile(join(extension, 'fixture-worker.js'), `
    import { installTranslation } from './translation-background.js';
    installTranslation(chrome);
    globalThis.fixturePings = 0;
    chrome.runtime.onConnect.addListener(port => {
      if (port.name !== 'breezer-translation-ui') return;
      port.onMessage.addListener(message => {
        if (message.type === 'ping') globalThis.fixturePings++;
      });
    });
  `);
  context = await chromium.launchPersistentContext(join(temporary, 'profile'), { channel: 'chromium', headless: true, args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension], viewport: { width: 960, height: 950 } });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;
  const page = await context.newPage(); await page.goto('http://127.0.0.1:' + port + '/article');
  await page.evaluate(() => {
    window.original = document.body.innerHTML;
    window.nodes = ['hello', 'article', 'link', 'form'].map(id => document.getElementById(id));
    window.submits = 0; document.getElementById('form').addEventListener('submit', event => { event.preventDefault(); window.submits++; });
  });
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  let ui = await context.newPage();
  const realIdle = Boolean(process.env.BREEZER_TRANSLATION_REAL_IDLE);
  if (!realIdle) await ui.clock.install();
  const captureGeometry = [];
  const capture = async file => {
    const geometry = await ui.evaluate(() => ({
      headings: [...document.querySelectorAll('h1')].map(node => ({ text: node.textContent, rect: node.getBoundingClientRect().toJSON() })),
      main: document.querySelector('main').getBoundingClientRect().toJSON(),
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      consentBoundaryContrast: (() => {
        const input = document.getElementById('consent'), style = getComputedStyle(input);
        const context = document.createElement('canvas').getContext('2d');
        const luminance = color => {
          context.fillStyle = color; context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, value, i) => {
            const channel = value / 255;
            return sum + (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
          }, 0);
        };
        const edge = luminance(style.borderTopColor), surface = luminance(getComputedStyle(input.closest('.sharing-group')).backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.querySelector('.translation-form')).backgroundColor : getComputedStyle(input.closest('.sharing-group')).backgroundColor);
        return (Math.max(edge, surface) + .05) / (Math.min(edge, surface) + .05);
      })(),
      sourceFit: (() => {
        const select = document.querySelector('#source'), style = getComputedStyle(select);
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d'); context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const label = select.selectedOptions[0]?.textContent || '';
        return { label, textWidth: context.measureText(label).width, availableWidth: select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
      })(),
    }));
    assert.equal(geometry.headings.length, 1, `${file} has one heading`);
    assert.ok(geometry.consentBoundaryContrast >= 3, `${file}: consent boundary has at least 3:1 contrast`);
    assert.ok(geometry.sourceFit.textWidth <= geometry.sourceFit.availableWidth, `${file}: selected source label fits before the chevron`);
    if (geometry.viewport.width <= 320) {
      const stacked = await ui.evaluate(() => document.getElementById('target').getBoundingClientRect().top > document.getElementById('source').getBoundingClientRect().bottom);
      assert.ok(stacked, `${file}: smallest layouts stack language controls`);
    }
    await ui.mouse.move(geometry.viewport.width - 2, 2);
    let previous;
    for (let attempt = 0; attempt < 3; attempt++) {
      await ui.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const image = await ui.screenshot({ animations: 'disabled' });
      const clearBelowContent = await ui.evaluate(async ({ png, bottom }) => {
        const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
        const start = Math.ceil((bottom + 8) * image.height / innerHeight);
        if (start >= image.height) return true;
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.fillStyle = getComputedStyle(document.body).backgroundColor; context.fillRect(0, 0, 1, 1);
        const background = context.getImageData(0, 0, 1, 1).data;
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, start, image.width, image.height - start).data;
        for (let y = 0; y < image.height - start; y += 8) for (let x = 8; x < image.width - 24; x += 8) {
          const index = (y * image.width + x) * 4;
          if ([0, 1, 2].some(channel => Math.abs(pixels[index + channel] - background[channel]) > 3)) return false;
        }
        return true;
      }, { png: image.toString('base64'), bottom: geometry.main.bottom });
      if (!clearBelowContent) { previous = undefined; continue; }
      if (previous?.equals(image)) {
        await writeFile(join(evidence, file), image);
        captureGeometry.push({ file, ...geometry, stableCaptures: attempt + 1, clearBelowContent });
        return;
      }
      previous = image;
    }
    assert.fail(`${file} did not settle across consecutive viewport captures`);
  };
  const setAppearance = appearance => ui.evaluate(async appearance => {
    const { startPanelTheme } = await import('./panel-theme.js');
    await startPanelTheme({ api: { breezerPrivate: { getAppearance: async () => appearance } } });
  }, appearance);
  const captureState = async state => {
    if (!process.env.BREEZER_AI_EVIDENCE) return;
    for (const colorMode of ['light', 'dark']) {
      await setAppearance({ theme: 'mint', colorMode });
      for (const width of state === 'before-sharing' ? [1200, 390, 320] : [1200, 390]) {
        await ui.setViewportSize({ width, height: width === 1200 ? 900 : 844 });
        await capture(`translation-${state}-${colorMode}${width === 390 ? '-narrow' : width === 320 ? '-320' : ''}.png`);
      }
    }
  };
  await ui.goto('chrome-extension://' + extensionId + '/translation.html?tab=' + tabId);
  let status = ui.locator('#status');
  await ui.locator('#languages').click();
  await ui.waitForFunction(() => document.getElementById('source').options.length > 1);
  assert.equal(requests.length, 0, 'loading languages sends no page text');
  assert.equal(await ui.locator('#translate').isDisabled(), true, 'consent is required');
  assert.equal(await ui.locator('#restore').isDisabled(), true, 'nothing can be restored before translation');
  await captureState('before-sharing');
  await ui.locator('#source').selectOption('es'); await ui.locator('#target').selectOption('en');
  assert.equal(await ui.getByRole('switch', { name: 'Translate new text while this window is open' }).isChecked(), false);
  await ui.getByRole('switch', { name: 'Translate new text while this window is open' }).check();
  assert.equal(await ui.getByRole('checkbox', { name: /Share visible page text/ }).isChecked(), false, 'automatic translation does not grant sharing consent');
  await ui.locator('#consent').check();
  assert.equal(await status.textContent(), 'Ready to translate.', 'sharing confirmation updates readiness');
  assert.equal(await ui.locator('#setup-help').isVisible(), false, 'connected setup instructions step aside');
  assert.equal(await ui.locator('#languages').textContent(), 'Reload languages');
  await ui.locator('#consent').uncheck();
  assert.equal(await ui.locator('#translate').isDisabled(), true);
  assert.match(await status.textContent(), /Confirm sharing/);
  await ui.locator('#consent').check();
  assert.equal(await status.textContent(), 'Ready to translate.');
  if (process.env.BREEZER_AI_EVIDENCE) {
    const captures = [];
    for (const theme of ['mint', 'tide', 'dusk', 'rose', 'pollen', 'graphite', '#3979bd']) for (const colorMode of ['light', 'dark']) {
      // The real MV3 translation session is ready; only the native appearance
      // bridge is supplied by this fixture, as in the other theme walkthroughs.
      await setAppearance({ theme, colorMode });
      for (const width of [1200, 390]) {
        await ui.setViewportSize({ width, height: width === 1200 ? 900 : 844 });
        assert.equal(await ui.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${theme}/${colorMode}/${width} translation overflow`);
        const file = `translation-${theme.startsWith('#') ? 'custom' : theme}-${colorMode}${width === 390 ? '-narrow' : ''}.png`;
        await capture(file);
        const contrast = await ui.locator('#translate').evaluate(button => {
          const context = document.createElement('canvas').getContext('2d');
          const luminance = color => {
            context.fillStyle = color; context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, value, index) => {
              const channel = value / 255;
              return sum + (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index];
            }, 0);
          };
          const style = getComputedStyle(button), ink = luminance(style.color), background = luminance(style.backgroundColor);
          return (Math.max(ink, background) + .05) / (Math.min(ink, background) + .05);
        });
        assert.ok(contrast >= 4.5, `${theme}/${colorMode} enabled translation action contrast: ${contrast}`);
        captures.push({ theme, colorMode, width, file, actionContrast: contrast });
      }
    }
    await writeFile(join(evidence, 'translation-appearance.json'), JSON.stringify({ captures, note: 'Real disposable MV3 translation session with a fixture appearance bridge. Native window geometry and native bridge execution remain unverified.' }, null, 2));
    await setAppearance({ theme: 'mint', colorMode: 'light' });
    await ui.setViewportSize({ width: 960, height: 950 });
  }
  await ui.locator('#translate').click(); await ui.waitForFunction(() => document.getElementById('status').textContent.includes('Watching'));
  assert.equal(await ui.locator('#cancel').isEnabled(), true, 'watching can be stopped without restoring');
  assert.equal(await ui.locator('#translate').isHidden(), true, 'running translation keeps its available Stop action instead of a disabled start button');
  assert.match(await page.locator('#article').textContent(), /^English:/);
  assert.equal(await page.locator('#hello').textContent(), ' English: Hola English: mundo. ');
  assert.equal(await page.locator('#injection img').count(), 0); assert.match(await page.locator('#injection').textContent(), /<img/);
  assert.equal(await page.evaluate(() => window.nodes.every(n => n === document.getElementById(n.id))), true);
  assert.equal(await page.locator('input').inputValue(), 'private@example.test');
  await page.locator('button').click(); assert.equal(await page.evaluate(() => window.submits), 1);
  assert.equal(await page.locator('select').inputValue(), 'Original choice');
  const submitted = requests.flatMap(r => r.q).join(' ');
  for (const excluded of ['Editor privado', 'No traducir', 'Hidden secret', 'Frame secret', 'Original choice', 'private@example.test', 'password']) assert.equal(submitted.includes(excluded), false, excluded);
  assert.ok(requests.every(r => r.source === 'es' && r.target === 'en' && r.format === 'text' && !r.api_key));
  const submittedRequestCount = requests.length;
  const pingsBefore = await worker.evaluate(() => globalThis.fixturePings);
  // Cross the visible window's heartbeat with virtual time. The optional
  // wall-clock run also exercises Chromium's own 30-second idle deadline.
  if (realIdle) await delayFor(35000);
  else {
    await ui.clock.fastForward(20000);
    await ui.clock.setSystemTime(Date.now());
  }
  const heartbeatDeadline = Date.now() + 5000;
  while (await worker.evaluate(() => globalThis.fixturePings) <= pingsBefore) {
    assert.ok(Date.now() < heartbeatDeadline, 'the visible translation window did not send a heartbeat');
    await delayFor(25);
  }
  assert.equal(requests.length, submittedRequestCount, 'the heartbeat sends no page text');
  assert.equal(await ui.locator('#restore').isEnabled(), true);
  await page.evaluate(() => { document.getElementById('dynamic').textContent = 'Texto nuevo'; });
  await page.waitForFunction(() => document.getElementById('dynamic').textContent.startsWith('English:'));
  await captureScreenshot(page, { path: join(evidence, 'translation-page-fixture.png'), fullPage: true });
  await captureScreenshot(ui, { path: join(evidence, 'translation-controls-fixture.png') });
  const beforeClose = requests.length;
  await ui.close();
  assert.match(await page.locator('#article').textContent(), /^English:/);
  // Reopening must recover the translated DOM even after the worker is gone.
  const cdp = await context.newCDPSession(page);
  const workerURL = worker.url();
  const workerTarget = async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(target => target.type === 'service_worker' && target.url === workerURL);
  const originalWorker = await workerTarget();
  assert.ok(originalWorker, 'translation has a running MV3 worker');
  assert.equal((await cdp.send('Target.closeTarget', { targetId: originalWorker.targetId })).success, true);
  const deadline = Date.now() + 5000;
  while (await workerTarget()) {
    assert.ok(Date.now() < deadline, 'MV3 worker did not stop');
    await delayFor(25);
  }
  ui = await context.newPage(); await ui.goto('chrome-extension://' + extensionId + '/translation.html?tab=' + tabId);
  status = ui.locator('#status');
  await ui.waitForFunction(() => document.getElementById('status').textContent.includes('remains'));
  assert.ok(await workerTarget(), 'reopening woke the MV3 worker');
  await cdp.detach();
  assert.equal(await ui.locator('#restore').isEnabled(), true, 'reopened windows can restore existing translated text');
  assert.equal(await ui.locator('#languages').isEnabled(), true);
  assert.equal(await ui.locator('#consent').isChecked(), false, 'sharing confirmation is not persisted');
  assert.equal(requests.length, beforeClose);
  await ui.locator('#restore').click(); await ui.waitForFunction(() => document.getElementById('status').textContent.includes('restored'));
  assert.equal(await ui.locator('#restore').isDisabled(), true, 'restoring clears the recoverable translation state');
  assert.equal(await page.locator('#article').textContent(), 'La biblioteca abre por la mañana. Puedes leer junto a la ventana y escuchar los pájaros.');
  assert.equal(await page.locator('#hello').textContent(), ' Hola mundo. ');
  assert.equal(await page.locator('#dynamic').textContent(), 'Texto nuevo');
  await ui.locator('#languages').click(); await ui.waitForFunction(() => document.getElementById('source').options.length > 1);
  await ui.locator('#consent').check();
  await page.evaluate(() => {
    const long = document.createElement('p'); long.id = 'long'; long.textContent = 'Documento largo. '.repeat(600); document.body.append(long);
    for (let i = 0; i < 80; i++) { const p = document.createElement('p'); p.className = 'many'; p.textContent = 'Párrafo ' + i; document.body.append(p); }
    const oversized = document.createElement('p'); oversized.id = 'oversized'; oversized.textContent = 'z'.repeat(100001); document.body.append(oversized);
  });
  fail = true;
  await ui.locator('#translate').click(); await ui.waitForFunction(() => document.getElementById('status').textContent.includes('rate limit'));
  assert.match(await status.textContent(), /Wait before retrying/);
  assert.equal(await ui.locator('#translate').isDisabled(), true);
  assert.match(await ui.locator('#translate').textContent(), /Retry in \d+s/);
  const rateLimitRequests = requests.length;
  await ui.locator('#translate').evaluate(button => button.click());
  assert.equal(requests.length, rateLimitRequests, 'disabled retry sends no request');
  await captureState('error');
  if (process.env.BREEZER_AI_EVIDENCE) await writeFile(join(evidence, 'translation-capture-geometry.json'), JSON.stringify(captureGeometry, null, 2));
  fail = false;
  const blocked = Promise.withResolvers();
  heldResponse = blocked.promise;
  const incoming = new Promise(resolve => { onRequest = resolve; });
  try {
    await ui.locator('#translate').click();
    assert.ok(await Promise.race([incoming, delayFor(10000, null, { ref: false })]),
      'retry must reach the provider before cancellation');
    await page.evaluate(() => { document.getElementById('article').textContent = 'Updated by the site during translation'; });
    await ui.locator('#cancel').click();
    await ui.waitForFunction(() => document.getElementById('status').textContent.includes('Stopped'));
    assert.equal(await page.locator('#hello').textContent(), ' Hola mundo. ');
  } finally {
    heldResponse = undefined;
    blocked.resolve();
  }
  await ui.locator('#translate').click(); await ui.waitForFunction(() => document.getElementById('status').textContent.includes('Watching'));
  assert.equal(await page.locator('.many').evaluateAll(nodes => nodes.every(n => n.textContent.startsWith('English:'))), true);
  assert.match(await page.locator('#long').textContent(), /^English:/);
  assert.equal((await page.locator('#oversized').textContent()).length, 100001);
  assert.match(await status.textContent(), /safety limit/);
  assert.ok(requests.every(r => r.q.length <= 32 && r.q.reduce((n, text) => n + text.length, 0) <= 4000));
  await page.evaluate(() => history.pushState({}, '', '/next'));
  await ui.waitForFunction(() => document.getElementById('status').textContent.includes('Page changed'));
  assert.equal(await page.locator('#hello').textContent(), ' Hola mundo. ');
  assert.equal(await page.locator('#article').textContent(), 'Updated by the site during translation');
  assert.equal(await page.locator('#long').textContent(), 'Documento largo. '.repeat(600));
  const count = requests.length; await page.evaluate(() => { document.getElementById('dynamic').textContent = 'Never send after navigation'; });
  assert.equal(requests.length, count);
  await ui.close();
  const settings = await context.newPage();
  await settings.goto('chrome-extension://' + extensionId + '/translation.html?tab=' + tabId);
  await settings.evaluate(async () => {
    const { mountTranslationSettings } = await import('./translation-settings.js');
    document.body.replaceChildren(); const container = document.createElement('div'); document.body.append(container);
    await mountTranslationSettings({ container, api: chrome });
  });
  const saveTranslation = settings.getByRole('button', { name: 'Save translation settings' });
  assert.equal(await saveTranslation.isDisabled(), true, 'unchanged preferences have no save action');
  await settings.locator('#translation-key').fill('temporary-key');
  assert.equal(await saveTranslation.isEnabled(), true);
  await settings.locator('#translation-key').fill('');
  assert.equal(await saveTranslation.isDisabled(), true, 'undoing the edit restores the unchanged state');
  await settings.locator('#translation-key').fill('local-draft-secret');
  await settings.locator('#translation-provider').selectOption('hosted');
  assert.equal(await settings.locator('#translation-key').inputValue(), '', 'changing providers clears an unsubmitted key draft');
  await settings.locator('#translation-key').fill('fixture-secret');
  await settings.getByRole('button', { name: 'Save translation settings' }).click();
  await settings.waitForFunction(() => document.body.textContent.includes('Saved.'));
  assert.equal(await settings.locator('#translation-key').inputValue(), '');
  await settings.locator('#translation-provider').selectOption('local');
  await settings.getByRole('button', { name: 'Save translation settings' }).click();
  // The save now re-reads under the settings lock; poll the worker's copy until it lands.
  let saved;
  for (let attempt = 0; attempt < 100; attempt++) {
    saved = await settings.evaluate(async () => (await chrome.storage.local.get('translation.v1'))['translation.v1']);
    if (saved.provider === 'local') break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(saved.provider, 'local');
  assert.equal(saved.apiKey, '', 'changing provider never forwards its credential');
  assert.equal(saved.source, 'es'); assert.equal(saved.target, 'en');
  assert.equal(await saveTranslation.isDisabled(), true, 'successful save returns to unchanged state');
  assert.equal(requests.length, count, 'settings and reopening never translate automatically');
  const plain = await context.newPage(); await plain.goto('http://127.0.0.1:' + port + '/plain');
  const plainId = await settings.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, plain.url());
  const unsupported = await context.newPage(); await unsupported.goto('chrome-extension://' + extensionId + '/translation.html?tab=' + plainId);
  await unsupported.locator('#languages').click(); await unsupported.waitForFunction(() => document.getElementById('source').options.length > 1);
  await unsupported.locator('#consent').check(); await unsupported.locator('#translate').click();
  await unsupported.waitForFunction(() => document.getElementById('status').textContent.includes('Only HTML pages'));
  assert.equal(requests.length, count, 'unsupported document sends no text');
});

test('live local LibreTranslate model translates the actual page in disposable Chromium', { skip: !process.env.BREEZER_TRANSLATION_LIVE && 'Set BREEZER_TRANSLATION_LIVE=1 with your local server running', timeout: 120000 }, async t => {
  assert.ok(chromium, 'Install Playwright first');
  const temporary = await mkdtemp(join(tmpdir(), 'breezer-translation-live-'));
  const evidence = process.env.BREEZER_AI_EVIDENCE || '/tmp/breezer-translation-evidence';
  await mkdir(evidence, { recursive: true });
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html lang="es"><meta charset="utf-8"><title>Live translation check</title><body style="font:22px/1.6 Georgia;margin:60px"><h1>Hola mundo</h1><p id="text">La biblioteca abre por la mañana.</p><a href="/next">Continuar leyendo</a><input value="untouched"><button>Enviar</button></body></html>'); });
  let context;
  t.after(async () => { await context?.close(); await close(server); await rm(temporary, { recursive: true, force: true }); });
  const port = await listen(server);
  const extension = join(temporary, 'extension'); await cp(resolve('features/ai/extension'), extension, { recursive: true });
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Breezer live translation acceptance fixture', version: '1.0', permissions: ['activeTab', 'scripting', 'tabs', 'contextMenus', 'storage'], host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'], background: { service_worker: 'fixture-worker.js', type: 'module' } }));
  await writeFile(join(extension, 'fixture-worker.js'), "import { installTranslation } from './translation-background.js'; installTranslation(chrome);");
  context = await chromium.launchPersistentContext(join(temporary, 'profile'), { channel: 'chromium', headless: true, args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension], viewport: { width: 900, height: 700 } });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage(); await page.goto('http://127.0.0.1:' + port + '/');
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  const ui = await context.newPage(); await ui.goto('chrome-extension://' + new URL(worker.url()).host + '/translation.html?tab=' + tabId);
  await ui.setViewportSize({ width: 480, height: 700 });
  await ui.locator('#languages').click(); await ui.waitForFunction(() => document.getElementById('source').options.length > 1);
  await ui.locator('#source').selectOption('es'); await ui.locator('#target').selectOption('en');
  await ui.locator('#consent').check(); await ui.locator('#translate').click();
  await ui.waitForFunction(() => document.getElementById('status').textContent === 'Page translated.', undefined, { timeout: 90000 });
  const result = { source: 'es', target: 'en', heading: await page.locator('h1').textContent(), sentence: await page.locator('#text').textContent(), input: await page.locator('input').inputValue(), status: await ui.locator('#status').textContent(), browser: context.browser()?.version() };
  // Check real model execution, not a promise of linguistic quality. The backup
  // Spanish model can omit "mundo" in this short greeting; retain its exact output.
  assert.match(result.heading, /Hello/i); assert.match(result.sentence, /library.*morning/i); assert.equal(result.input, 'untouched');
  await captureScreenshot(page, { path: join(evidence, 'translation-page-live.png') }); await captureScreenshot(ui, { path: join(evidence, 'translation-controls-live.png') });
  await ui.locator('#restore').click(); await page.waitForFunction(() => document.querySelector('h1').textContent === 'Hola mundo');
  result.restored = await page.locator('#text').textContent(); assert.equal(result.restored, 'La biblioteca abre por la mañana.');
  await writeFile(join(evidence, 'translation-live.json'), JSON.stringify(result, null, 2));
});
