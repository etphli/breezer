import { captureScreenshot } from './browser-test-utils.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFixture } from './settings-browser-fixture.mjs';
import { TRANSLATION_KEY } from '../../features/ai/extension/translation-provider.js';
import { SEARCH_KEY } from '../../features/ai/extension/assistant-search.js';

// Drives the redesigned Settings page (category navigation, search and the Other tab)
// in a headless browser against fake chrome.* APIs. Native hosting is out of scope.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../features/ai/extension');
const evidence = process.env.BREEZER_AI_EVIDENCE || '/tmp/breezer-ai-evidence';
const executablePath = process.env.BREEZER_TEST_BROWSER || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
let chromium = null;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch { /* reported by skip below */ }
const skip = !chromium ? 'playwright is not installed' : (executablePath && !existsSync(executablePath) ? `no browser at ${executablePath}` : false);


async function startServer() {
  const server = createServer(async (request, response) => {
    try {
      const path = resolve(root, `.${new URL(request.url, 'http://localhost').pathname}`);
      if (!path.startsWith(`${root}/`)) throw new Error('Outside fixture root');
      response.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png' })[extname(path)] || 'application/octet-stream');
      response.end(await readFile(path));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

test('settings categories, search, Other and narrow layout work in a real browser', { skip }, async () => {
  await mkdir(evidence, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/workspace.html`;
  const browser = await chromium.launch({ executablePath, headless: true });
  const errors = [];
  const open = async ({ hash = '#/settings', colorMode = 'light', theme = 'mint', width = 1200, height = 860, reducedMotion = 'no-preference', initialLocal = {}, delayTranslation = false, browserPreferences = false } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: colorMode, reducedMotion });
    await context.addInitScript(installFixture, { colorMode, theme, initialLocal, browserPreferences });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) errors.push(`${message.text()} ${message.location().url}`); });
    if (delayTranslation) await page.route('**/translation-settings.js', async route => {
      await new Promise(resolve => setTimeout(resolve, 400));
      await route.continue();
    });
    await page.goto(`${base}${hash}`);
    await page.locator('#settings-title').waitFor();
    await page.locator('#theme-swatches [role="radio"]').first().waitFor({ state: 'attached' });
    return page;
  };
  const current = (page) => page.locator('.nav-item[aria-current="page"]').innerText();
  const visiblePages = (page) => page.locator('.settings-page:not([hidden])').evaluateAll((nodes) => nodes.map((node) => node.dataset.page));
  try {
    const preferences = await open({ browserPreferences: true, theme: 'tide' });
    await preferences.getByRole('link', { name: 'Browser tools', exact: true }).click();
    const engine = preferences.getByRole('combobox', { name: 'Default search engine' });
    await engine.selectOption('d');
    await preferences.waitForFunction(() => fx.searchEngines.selected === 'd');
    await preferences.getByRole('combobox', { name: 'Default page zoom' }).selectOption('67');
    await preferences.waitForFunction(() => fx.zoom === 2 / 3);
    assert.equal(await preferences.getByRole('checkbox', { name: 'Search suggestions' }).isDisabled(), true);
    const startup = preferences.getByRole('combobox', { name: 'On startup' });
    await startup.selectOption('1');
    await preferences.waitForFunction(() => fx.nativePrefs['session.restore_on_startup'].value === 1);
    const download = preferences.getByRole('checkbox', { name: 'Ask where to save downloads' });
    await download.check();
    await preferences.waitForFunction(() => fx.nativePrefs['download.prompt_for_download'].value === true);
    await preferences.evaluate(() => fx.setNativePref('download.prompt_for_download', false));
    await preferences.waitForFunction(() => !document.querySelector('#download-prompt_for_download').checked);
    await captureScreenshot(preferences, { path: join(evidence, 'settings-browser-preferences.png') });
    await preferences.evaluate(() => { fx.failPreference = 'download.prompt_for_download'; });
    await download.click();
    await preferences.getByText('Couldn’t save this setting.', { exact: true }).waitFor();
    assert.equal(await download.isChecked(), false);
    await preferences.reload();
    await engine.locator('option:checked').filter({ hasText: 'DuckDuckGo' }).waitFor({ state: 'attached' });
    assert.equal(await startup.inputValue(), '1');
    await preferences.locator('#settings-search').fill('default search engine');
    await preferences.getByRole('option', { name: /Default search engine.*DuckDuckGo/ }).waitFor();
    await preferences.keyboard.press('Enter');
    assert.equal(await engine.evaluate(node => node === document.activeElement), true);
    await preferences.getByRole('link', { name: 'Assistant', exact: true }).click();
    const key = preferences.locator('#brave-search-key');
    const removeKey = preferences.getByRole('button', { name: 'Remove key' });
    await preferences.locator('#brave-search-status', { hasText: 'No API key saved.' }).waitFor();
    await preferences.evaluate(storageKey => chrome.storage.local.set({ [storageKey]: 'FixtureSearchKey0123456' }), SEARCH_KEY);
    await preferences.waitForFunction(() => !document.getElementById('brave-search-remove').disabled);
    assert.equal(await key.inputValue(), '');
    await preferences.evaluate(storageKey => chrome.storage.local.remove(storageKey), SEARCH_KEY);
    await preferences.waitForFunction(() => document.getElementById('brave-search-remove').disabled);
    await key.fill('FixtureSearchKey0123456');
    await preferences.getByRole('button', { name: 'Save key' }).click();
    await preferences.getByText('API key saved on this device.', { exact: true }).waitFor();
    assert.equal(await key.inputValue(), '');
    await removeKey.click();
    await preferences.locator('#brave-search-status', { hasText: 'No API key saved.' }).waitFor();
    await preferences.context().close();

    const loading = await open({ delayTranslation: true });
    await loading.locator('#settings-search').fill('translation provider');
    await loading.locator('#settings-results .result-title').filter({ hasText: /^Translation provider$/ }).waitFor();
    assert.equal(await loading.locator('.nav-item[data-category="languages"]').isVisible(), true);
    await loading.context().close();
    // ---------------------------------------------------------- categories
    const page = await open();
    await page.waitForTimeout(700); // let the import card finish its entrance
    assert.equal(await current(page), 'General');
    assert.deepEqual(await visiblePages(page), ['general']);
    assert.equal(await page.locator('#settings-crumb').innerText(), 'General');
    assert.equal(await page.evaluate(() => fx.calls.some(call => call[0] === 'sendNativeMessage')), false, 'General does not start model discovery');
    await page.setViewportSize({ width: 1440, height: 900 });
    const pane = await page.locator('.settings-main').boundingBox();
    const column = await page.locator('.settings-column').boundingBox();
    const heading = await page.locator('.crumbs').boundingBox();
    const group = await page.locator('[data-page="general"] .setting-group').first().boundingBox();
    assert.ok(Math.abs(column.x + column.width / 2 - (pane.x + pane.width / 2)) < 1, 'settings column is centered in the main pane');
    assert.ok(Math.abs(heading.x - group.x) < 1, 'heading and content share the same left edge');
    await captureScreenshot(page, { path: join(evidence, 'settings-redesign-general-light.png') });

    // The sync module is mounted, and this browser fixture deliberately lacks
    // its native bridge. Discovery must explain that limitation without success.
    await page.locator('.nav-item[data-category="sync"]').waitFor();
    await page.getByRole('link', { name: 'Sync', exact: true }).click();
    await page.getByText('Sync is not available in this version. Saved data stays on this device.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Open update settings', exact: true }).isEnabled(), true);
    await captureScreenshot(page, { path: join(evidence, 'settings-sync-unavailable-fixture.png') });
    await page.getByRole('button', { name: 'Open update settings', exact: true }).click();
    await page.waitForFunction(() => location.hash === '#/settings/general');
    await page.getByRole('button', { name: 'Check for updates', exact: true }).waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('button', { name: 'Check for updates', exact: true }).isVisible(), true);
    // Feature modules from FEATURE_MOUNTS add their category once rendered.
    await page.locator('.nav-item[data-category="languages"]').waitFor();
    assert.equal(await page.locator('.nav-item[data-category="assistant"]').isVisible(), true, 'context settings mounted');
    await page.getByRole('link', { name: 'Assistant', exact: true }).click();
    const defaultModel = page.getByRole('combobox', { name: 'Default model' });
    await page.getByText('Automatic uses GPT-6.2 Sol.', { exact: true }).waitFor();
    await defaultModel.click();
    assert.equal(await defaultModel.evaluate(node => node.matches(':open') && getComputedStyle(node, '::picker(select)').appearance === 'base-select'), true, 'the model picker uses a styleable in-page menu');
    assert.ok((await defaultModel.boundingBox()).height >= 40, 'the model control is at least 40px tall');
    await captureScreenshot(page, { path: join(evidence, 'settings-ai-model-picker-open.png') });
    await page.keyboard.press('Escape');
    assert.deepEqual(await defaultModel.locator('option').allTextContents(), ['Automatic', 'GPT-6.2 Sol', 'GPT-6 Luna']);
    await defaultModel.selectOption({ label: 'GPT-6 Luna' });
    await page.waitForFunction(() => fx.local.breezerModel?.model === 'gpt-6-luna');
    await page.reload();
    await defaultModel.locator('option:checked').filter({ hasText: 'GPT-6 Luna' }).waitFor({ state: 'attached' });
    await captureScreenshot(page, { path: join(evidence, 'settings-ai-default-model.png') });
    await page.evaluate(() => chrome.storage.local.set({ breezerModel: { provider: 'codex', model: 'gpt-6.2-sol' } }));
    await defaultModel.locator('option:checked').filter({ hasText: 'GPT-6.2 Sol' }).waitFor({ state: 'attached' });
    await page.evaluate(() => { fx.failModelDiscovery = true; });
    await page.getByRole('button', { name: 'Refresh models' }).click();
    await page.getByText('Couldn’t load models. Try refreshing.', { exact: true }).waitFor();
    assert.equal(await defaultModel.inputValue(), 'codex:gpt-6.2-sol');
    await page.evaluate(() => { fx.failModelDiscovery = false; });
    await page.getByRole('button', { name: 'Refresh models' }).click();
    await defaultModel.selectOption({ label: 'Automatic' });
    await page.waitForFunction(() => fx.local.breezerModel === null);
    await page.getByText('Local context is off. No browsing activity is being remembered.', { exact: true }).waitFor({ state: 'attached' });
    const contextError = page.locator('#context-settings [role="alert"]');
    assert.equal(await contextError.isHidden(), true, await contextError.textContent());
    for (const toggle of await page.locator('#context-settings .toggle:visible').all()) {
      const box = await toggle.boundingBox();
      assert.ok(box.width >= 32 && box.height >= 20, 'activity toggles retain the shared switch geometry');
    }
    await page.locator('[data-context-control="enabled"]').check();
    await page.getByRole('button', { name: 'Save choices', exact: true }).click();
    await page.getByRole('heading', { name: 'Activity summary', exact: true }).waitFor();
    const consent = page.locator('[data-context-control="consent"]');
    assert.equal(await consent.isChecked(), false, 'local memory never enables provider consent');
    assert.equal(await page.getByRole('button', { name: 'Summarize with GPT-6 Luna', exact: true }).isDisabled(), true);
    await page.locator('[data-context-control="enabled"]').uncheck();
    await page.getByRole('button', { name: 'Turn off and erase', exact: true }).click();
    await page.getByRole('heading', { name: 'Activity summary', exact: true }).waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: 'General', exact: true }).click();

    await page.getByRole('link', { name: 'Appearance' }).click();
    assert.equal(await current(page), 'Appearance');
    assert.deepEqual(await visiblePages(page), ['appearance']);
    assert.match(page.url(), /#\/settings\/appearance$/);
    await page.locator('#custom-theme-color').fill('#ab3456');
    await page.locator('#custom-theme-apply').click();
    await page.waitForFunction(() => window.fx.appearance.theme === '#ab3456');
    await captureScreenshot(page, { path: join(evidence, 'settings-redesign-appearance-light.png') });


    // Back returns to the previous category without reloading the page.
    await page.evaluate(() => { window.__sameDocument = true; });
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('.nav-item[aria-current="page"]')?.dataset.category === 'general');
    assert.equal(await page.evaluate(() => window.__sameDocument), true, 'category changes do not reload');

    // Keyboard: arrows move through categories, Enter opens one.
    await page.locator('.nav-item[aria-current="page"]').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.category), 'layout');
    await page.keyboard.press('Enter');
    assert.equal(await current(page), 'Layout');
    await page.locator('#frameless').click();
    await page.waitForFunction(() => window.fx.appearance.frameless === false);

    // Deep links and reloads keep the category; persisted values render.
    await page.reload();
    await page.locator('#settings-title').waitFor();
    await page.waitForFunction(() => document.getElementById('frameless').getAttribute('aria-checked') === 'false');
    assert.equal(await current(page), 'Layout');
    await page.locator('#frameless').click();
    await page.waitForFunction(() => window.fx.appearance.frameless === true);

    // ---------------------------------------------------------- search
    await page.keyboard.press('Escape');
    await page.locator('body').click({ position: { x: 600, y: 600 } });
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-search', '/ focuses search');
    await page.keyboard.type('dark mode');
    await page.locator('#settings-results [role="option"]').first().waitFor();
    assert.equal(await page.locator('#settings-search').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await visiblePages(page), [], 'results replace the page');
    assert.equal(await page.locator('#settings-results [aria-selected="true"] .result-title').innerText(), 'Color mode');
    assert.equal(await page.locator('#settings-results [aria-selected="true"] .result-meta').innerText(), 'Light');
    assert.equal(await page.locator('#settings-crumb').innerText(), 'Search');
    await captureScreenshot(page, { path: join(evidence, 'settings-redesign-search-light.png') });
    await page.keyboard.press('Enter');
    assert.equal(await current(page), 'Appearance');
    assert.equal(await page.locator('#settings-search').inputValue(), '', 'search clears after choosing');
    assert.equal(await page.evaluate(() => document.activeElement.closest('[data-field]')?.dataset.field), 'colorMode', 'focus lands on the setting');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-checked')), 'true');

    // Feature-mounted controls are searchable by their keywords.
    await page.locator('#settings-search').fill('passkeys');
    const passkeys = await page.locator('#settings-results [role="option"] .result-title').allInnerTexts();
    assert.ok(passkeys.includes('Passwords'), `passkeys finds Passwords: ${passkeys}`);
    await page.locator('#settings-search').fill('translate');
    await page.locator('#settings-results [aria-selected="true"]').click();
    assert.equal(await current(page), 'Translation');
    assert.equal(await page.evaluate(() => document.activeElement.closest('#translation-settings') !== null), true);
    assert.equal(await page.locator('#translation-clear-key').isHidden(), true, 'no removal control without a saved key');
    for (const colorMode of ['light', 'dark']) {
      const savedKeyPage = await open({ colorMode, width: 390, height: 844, initialLocal: { [TRANSLATION_KEY]: { provider: 'hosted', apiKey: 'fixture-provider-key' } } });
      await savedKeyPage.getByRole('combobox', { name: 'Settings category' }).selectOption('languages');
      await savedKeyPage.locator('#translation-provider').waitFor();
      assert.equal(await savedKeyPage.locator('#translation-clear-key').isVisible(), true, 'saved credentials expose their removal choice');
      assert.equal(await savedKeyPage.locator('#translation-key').inputValue(), '', 'saved credentials are never displayed');
      assert.notEqual(await savedKeyPage.locator('#translation-provider').evaluate(node => getComputedStyle(node).backgroundImage), 'none', 'provider select keeps its arrow in both color modes');
      const providerBounds = await savedKeyPage.locator('#translation-provider').boundingBox();
      const keyBounds = await savedKeyPage.locator('#translation-key').boundingBox();
      assert.ok(Math.abs(providerBounds.x - keyBounds.x) < 1 && Math.abs(providerBounds.width - keyBounds.width) < 1, 'related translation controls share both narrow edges');
      await savedKeyPage.locator('.setting-row:has(#translation-clear-key) .setting-label').click();
      assert.equal(await savedKeyPage.evaluate(key => window.fx.local[key].apiKey, TRANSLATION_KEY), 'fixture-provider-key', 'the row heading does not activate destructive removal');
      await captureScreenshot(savedKeyPage, { path: join(evidence, `settings-translation-saved-key-${colorMode}-narrow.png`), animations: 'disabled' });
      await savedKeyPage.locator('#translation-provider').selectOption('local');
      assert.equal(await savedKeyPage.locator('#translation-clear-key').isHidden(), true, 'removal applies only to the saved provider');
      await savedKeyPage.locator('#translation-provider').selectOption('hosted');
      await savedKeyPage.locator('#translation-clear-key').click();
      await savedKeyPage.getByText('Saved API key removed.', { exact: true }).waitFor();
      assert.equal(await savedKeyPage.locator('#translation-clear-key').isHidden(), true);
      assert.equal(await savedKeyPage.evaluate(key => window.fx.local[key].apiKey, TRANSLATION_KEY), '');
      await savedKeyPage.context().close();
    }
    await page.locator('#settings-search').fill('organato key');
    await page.getByRole('option', { name: 'Organato API key', exact: true }).click();
    assert.equal(await current(page), 'New tab and Organato');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'organato-key');

    // Native destinations open beside Settings, like the Browser settings rows.
    await page.locator('#settings-search').fill('cookies');
    await page.locator('#settings-results [role="option"]').first().waitFor();
    assert.equal(await page.locator('#settings-results [aria-selected="true"] .result-title').innerText(), 'Privacy and security');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.fx.calls.some(([name, props]) => name === 'tabs.create' && props.url === 'chrome://settings/privacy'));

    // No results: say so, and offer Chromium's own search for the same words.
    await page.locator('#settings-search').fill('zzqx flux');
    await page.getByText('No Breezer settings match “zzqx flux”.').waitFor();
    assert.match(await page.locator('#settings-search-status').innerText(), /No Breezer settings match/);
    await captureScreenshot(page, { path: join(evidence, 'settings-redesign-no-results-light.png') });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.fx.calls.some(([name, props]) => name === 'tabs.create' && props.url === 'chrome://settings/?search=zzqx%20flux'));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#settings-results').isHidden(), true, 'Escape closes results');
    assert.equal(await page.locator('.settings-page:not([hidden])').count(), 1);

    // ---------------------------------------------------------- Other
    await page.getByRole('button', { name: 'All browser settings' }).click();
    await page.waitForFunction(() => window.fx.calls.some(([name, id, props]) => name === 'tabs.update' && id === 42 && props.url === 'chrome://settings/'));
    assert.equal(await page.locator('#native-settings-error').isHidden(), true);

    // ---------------------------------------------------------- dark, narrow, reduced motion
    const dark = await open({ hash: '#/settings/general', colorMode: 'dark' });
    await dark.waitForTimeout(700); // let the import card finish its entrance
    await captureScreenshot(dark, { path: join(evidence, 'settings-redesign-general-dark.png') });
    await dark.getByRole('link', { name: 'Layout' }).click();
    await captureScreenshot(dark, { path: join(evidence, 'settings-redesign-layout-dark.png') });
    for (const [name, file] of [['Passwords', 'passwords'], ['Translation', 'languages'], ['Browser tools', 'browser'], ['Spaces', 'spaces'], ['Assistant', 'assistant'], ['Layout', 'layout']]) {
      await dark.locator('#settings-categories').getByRole('link', { name, exact: true }).click();
      await captureScreenshot(dark, { path: join(evidence, `settings-redesign-${file}-dark.png`) });
    }
    const contrast = await dark.evaluate(() => {
      const rgb = (value) => { const parts = value.match(/[\d.]+/g).slice(0, 3).map(Number); return value.startsWith('color(') ? parts.map((c) => c * 255) : parts; };
      const lum = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const small = document.querySelector('.settings-page:not([hidden]) .setting-row small');
      const group = getComputedStyle(small.closest('.setting-group')).backgroundColor;
      const nav = getComputedStyle(document.querySelector('.settings-nav')).backgroundColor;
      return { description: ratio(getComputedStyle(small).color, group), navText: ratio(getComputedStyle(document.querySelector('.nav-item:not([aria-current])')).color, nav) };
    });
    assert.ok(contrast.description >= 4.5, `description contrast ${contrast.description}`);
    assert.ok(contrast.navText >= 4.5, `nav contrast ${contrast.navText}`);

    const narrow = await open({ hash: '#/settings/layout', width: 390, height: 844, reducedMotion: 'reduce' });
    assert.equal(await current(narrow), 'Layout');
    const overflow = await narrow.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, 'no horizontal page scroll at 390 px');
    assert.equal(await narrow.getByRole('combobox', { name: 'Settings category' }).inputValue(), 'layout');
    await narrow.getByRole('combobox', { name: 'Settings category' }).selectOption('privacy');
    assert.equal(await current(narrow), 'Privacy');
    await narrow.getByRole('combobox', { name: 'Settings category' }).selectOption('layout');
    assert.equal(await narrow.locator('#settings-search').evaluate((node) => node.getBoundingClientRect().top >= 0), true);
    await captureScreenshot(narrow, { path: join(evidence, 'settings-redesign-layout-narrow.png') });
    await narrow.locator('#settings-search').fill('font');
    await narrow.keyboard.press('Enter');
    assert.equal(await current(narrow), 'Appearance');
    assert.equal(await narrow.evaluate(() => document.activeElement.id), 'sidebar-font-size');
    assert.equal(await narrow.locator('.search-hit').evaluate((node) => getComputedStyle(node).animationName), 'none', 'no highlight animation under reduced motion');

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});

test('RecallOS connector checks status on open and clears the token on connect', { skip }, async () => {
  const server = await startServer();
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript({ content: `(${installFixture.toString()})({colorMode:'light',theme:'mint'});
      const native = chrome.runtime.sendNativeMessage;
      let saved = null;
      chrome.runtime.sendNativeMessage = async (host, message) => {
        if (message.type !== 'recallos-settings') return native(host, message);
        if (message.action === 'connect') {
          if (message.token !== 'fixture-token') return {type:'recallos-settings-result',ok:false,error:'Invalid token'};
          saved = {domain:message.domain,origin:message.origin};
        }
        if (message.action === 'disconnect') saved = null;
        return {type:'recallos-settings-result', ok:true, connection:saved};
      };` });
    await page.goto(`http://127.0.0.1:${server.address().port}/workspace.html#/settings/assistant`);
    await page.locator('#recallos-settings summary').click();
    const status = page.locator('#recallos-connection-status');
    await status.getByText('Disconnected', { exact: true }).waitFor();
    await page.getByLabel('Hub address').fill('http://127.0.0.1:8765');
    await page.getByLabel('Domain ID').fill('projects');
    await page.getByLabel('Client token').fill('fixture-token');
    await page.locator('#recallos-form button[type=submit]').click();
    await status.getByText('Connected to projects at http://127.0.0.1:8765.').waitFor();
    assert.equal(await page.getByLabel('Client token').inputValue(), '');
    await mkdir(evidence, { recursive: true });
    await captureScreenshot(page, { path: join(evidence, 'recallos-settings.png') });
    await page.locator('#recallos-disconnect').click();
    await status.getByText('Disconnected', { exact: true }).waitFor();
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); }
});

test('settings search reuses its DOM index and sees synchronous content changes', { skip }, async () => {
  const server = await startServer();
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(installFixture, { colorMode: 'light', theme: 'mint' });
    await page.goto(`http://127.0.0.1:${server.address().port}/workspace.html#/settings/general`);
    await page.locator('#theme-swatches [role="radio"]').first().waitFor({ state: 'attached' });
    await page.waitForTimeout(500);
    const result = await page.evaluate(() => {
      const root = document.querySelector('#settings');
      const query = root.querySelectorAll.bind(root);
      let scans = 0;
      root.querySelectorAll = selector => {
        if (selector === '.settings-page[data-page]') scans++;
        return query(selector);
      };
      const search = document.querySelector('#settings-search');
      const run = value => { search.value = value; search.dispatchEvent(new Event('input', { bubbles: true })); };
      for (let i = 0; i < 10; i++) run(i % 2 ? 'tab' : 'theme');
      const cachedScans = scans;
      const row = document.createElement('div');
      row.className = 'setting-row';
      row.innerHTML = '<label class="setting-label">Zebrafish setting</label>';
      document.querySelector('.settings-page[data-page="general"]').append(row);
      run('zebrafish');
      const added = document.querySelector('#settings-results').textContent.includes('Zebrafish setting');
      row.hidden = true;
      run('zebrafish');
      const hidden = !document.querySelector('#settings-results').textContent.includes('Zebrafish setting');
      row.hidden = false;
      row.querySelector('label').textContent = 'Axolotl setting';
      run('axolotl');
      const renamed = document.querySelector('#settings-results').textContent.includes('Axolotl setting');
      return { cachedScans, scans, added, hidden, renamed };
    });
    assert.deepEqual(result, { cachedScans: 1, scans: 4, added: true, hidden: true, renamed: true });
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); }
});
