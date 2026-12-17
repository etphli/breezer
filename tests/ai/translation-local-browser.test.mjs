import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, extensionRoot } from './browser-test-utils.mjs';

// Supply only the model interfaces inside the isolated extension world.
// The popup, tab messaging, content traversal and restore are production code.
const models = `
const log = value => document.body.dataset.calls = JSON.stringify([...JSON.parse(document.body.dataset.calls || '[]'), value]);
Object.defineProperty(globalThis, 'LanguageDetector', { value: {
  availability: async () => document.body.dataset.detector || 'available',
  create: async () => ({
    detect: async text => { log(['detect', text]); return [{ detectedLanguage: 'es', confidence: 0.99 }]; },
    destroy() { log('detector closed'); }
  })
}});
Object.defineProperty(globalThis, 'Translator', { value: {
  availability: async pair => { log(pair); return document.body.dataset.model || 'available'; },
  create: async () => {
    log('created');
    return {
      async translate(text) {
        log(text);
        if (document.body.dataset.hold) await new Promise(resolve => setTimeout(resolve, 600));
        return '<b>' + text + '</b>';
      },
      destroy() { log('closed'); }
    };
  }
}});
`;

test('installed models use viewport text first, preserve markup and never contact a provider', {
  skip: !chromium && 'Playwright unavailable', timeout: 45000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'breezer-local-'));
  const extension = join(root, 'extension');
  let context;
  t.after(async () => { await context?.close(); await rm(root, { recursive: true, force: true }); });
  await cp(extensionRoot, extension, { recursive: true });
  const script = join(extension, 'translation-content.js');
  await writeFile(script, models + await readFile(script, 'utf8'));
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Local translation fixture', version: '1',
    permissions: ['tabs', 'scripting', 'storage', 'contextMenus'], host_permissions: ['https://fixture.test/*'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(extension, 'worker.js'), `
    import { installTranslation } from './translation-background.js';
    globalThis.requests = [];
    globalThis.fetch = async url => { requests.push(String(url)); throw new Error('Unexpected request'); };
    installTranslation(chrome);
  `);
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 480, height: 650 },
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.route('https://fixture.test/', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <p>Antes</p><div style="height:2000px"></div>
    <p id="article"> Hola <a href="/next"><strong>mundo</strong></a> </p>
    <input value="private"><code>secret</code><p translate="no">excluded</p><p hidden>hidden</p>
    <div style="height:2000px"></div><p>Después</p>` }));
  await page.goto('https://fixture.test/');
  await page.evaluate(() => {
    window.link = document.querySelector('a');
    window.text = document.querySelector('strong').firstChild;
    link.scrollIntoView({ block: 'center' });
  });
  const tab = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://fixture.test/*' }))[0].id);
  const ui = await context.newPage();
  ui.setDefaultTimeout(5000);
  await ui.goto('chrome-extension://' + new URL(worker.url()).host + '/translation.html?tab=' + tab);
  const calls = () => page.evaluate(() => JSON.parse(document.body.dataset.calls || '[]'));
  const state = name => ui.waitForSelector('#status[data-state="' + name + '"]');
  await state('ready');
  assert.equal(await ui.isChecked('#on-device'), false);
  await ui.check('#on-device');
  assert.equal(await ui.isDisabled('#translate'), true);
  await ui.check('#consent');
  await ui.click('#translate');
  await state('done');
  assert.deepEqual(await calls(), [
    ['detect', 'Hola mundo'], 'detector closed', { sourceLanguage: 'es', targetLanguage: 'en' },
    'created', 'Hola', 'mundo', 'Antes', 'Después', 'closed',
  ]);
  assert.equal(await page.textContent('#article'), ' <b>Hola</b> <b>mundo</b> ');
  assert.ok(await page.evaluate(() => link === document.querySelector('a') && text === document.querySelector('strong').firstChild &&
    link.getAttribute('href') === '/next' && !document.querySelector('b')));
  await page.evaluate(() => { document.querySelector('p').firstChild.data = 'Edited'; });
  await ui.click('#restore');
  await state('ready');
  assert.equal(await page.textContent('#article'), ' Hola mundo ');
  assert.equal(await page.locator('p').first().textContent(), 'Edited');

  for (const [kind, reason] of [['detector', /detection unavailable/], ['model', /pair is unavailable/]]) {
    await page.evaluate(kind => { document.body.dataset.calls = '[]'; document.body.dataset[kind] = 'downloadable'; }, kind);
    await ui.click('#translate');
    await state('error');
    assert.match(await ui.textContent('#status'), reason);
    assert.ok(!(await calls()).includes('created'));
    await page.evaluate(kind => { delete document.body.dataset[kind]; }, kind);
  }
  await ui.selectOption('#source', 'es');
  await page.evaluate(() => { document.body.dataset.calls = '[]'; document.body.dataset.hold = 'yes'; });
  await ui.click('#translate');
  await page.waitForFunction(() => document.body.dataset.calls.includes('Hola'));
  await ui.click('#cancel');
  await state('cancelled');
  await page.waitForTimeout(750);
  assert.equal(await page.textContent('#article'), ' Hola mundo ');
  assert.deepEqual(await calls(), [{ sourceLanguage: 'es', targetLanguage: 'en' }, 'created', 'Hola', 'closed']);
  await ui.uncheck('#on-device');
  assert.equal(await ui.isChecked('#consent'), false);
  assert.equal(await ui.isDisabled('#translate'), true);
  await page.evaluate(() => { delete document.body.dataset.hold; document.body.dataset.calls = '[]'; });
  await ui.check('#on-device');
  await ui.check('#dynamic');
  await ui.check('#consent');
  await ui.click('#translate');
  await state('done');
  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.id = 'later'; paragraph.textContent = 'Nuevo';
    document.body.append(paragraph);
  });
  await page.waitForFunction(() => document.querySelector('#later').textContent === '<b>Nuevo</b>');
  assert.equal((await calls()).filter(value => value === 'created').length, 1);
  const exclude = ui.getByRole('button', { name: 'Never translate this site' });
  assert.equal(await exclude.count(), 1);
  await exclude.click();
  await state('excluded');
  await page.waitForFunction(() => document.querySelector('#later').textContent === 'Nuevo');
  assert.equal((await calls()).at(-1), 'closed');
  const before = await calls();
  await ui.reload();
  await state('excluded');
  assert.equal(await ui.isVisible('#languages'), false);
  assert.equal(await ui.isVisible('#on-device'), false);
  await ui.getByRole('button', { name: 'Allow translation on this site' }).click();
  await state('ready');
  assert.equal(await ui.isChecked('#consent'), false);
  assert.deepEqual(await calls(), before);
  await ui.check('#on-device');
  await ui.check('#dynamic');
  await ui.check('#consent');
  await ui.click('#translate');
  await state('done');
  await page.evaluate(() => {
    const article = document.createElement('article');
    article.innerHTML = '<details><summary>Resumen</summary><p>Más <a href="/more">texto</a></p></details>';
    document.body.append(article);
  });
  await page.waitForFunction(() => document.querySelector('summary').textContent === '<b>Resumen</b>');
  await state('done');
  assert.equal(await page.textContent('article p'), 'Más texto');
  await page.evaluate(() => { document.querySelector('details').open = true; });
  await page.waitForFunction(() => document.querySelector('article p').textContent === '<b>Más</b> <b>texto</b>', null, { timeout: 3000 });
  await page.evaluate(() => history.pushState({}, '', '/next'));
  await state('navigation');
  assert.equal(await page.textContent('article p'), 'Más texto');
  assert.equal(await page.textContent('#later'), 'Nuevo');
  assert.equal((await calls()).at(-1), 'closed');
  assert.equal(await ui.isDisabled('#translate'), true);
  assert.deepEqual(await worker.evaluate(() => requests), []);
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('translation.v1')), {});
});
