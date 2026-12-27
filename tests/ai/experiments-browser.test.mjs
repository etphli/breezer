import test from 'node:test';
import assert from 'node:assert/strict';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, evidenceEnabled, serveFavicons, skip } from './browser-test-utils.mjs';
import { NOW, CONNECTED, installFixture as installNewTabFixture } from './newtab-browser-fixture.mjs';
import { installFixture as installSettingsFixture } from './settings-browser-fixture.mjs';
import { installPanelFixture } from './panel-browser-fixture.mjs';
import { installPanelAreaEvents } from './fixtures/host-main-port/panel-storage-fixture.mjs';

// Drives Settings > Experiments and the experimental New Tab in a real browser
// against chrome.* fixtures. All data is disposable test data.
const evidence = evidenceDir(new URL('../../build/support/experiments-evidence', import.meta.url).pathname);
const suite = browserSuite({ handle: serveFavicons });

// Runs after the shared New Tab fixture: seeds the experiments record once and adds
// the APIs the experiments use (search, side panel, windows, session storage).
function seedNewTab({ experiments, conversations = {}, chatTabs = [], windowState = 'normal' }) {
  if (experiments && !localStorage.getItem('shortcut-fixture')) localStorage.setItem('shortcut-fixture', JSON.stringify({ breezerExperiments: experiments }));
  window.fxSeed = { conversations, chatTabs, windowState };
}
function extendNewTab() {
  const fx = window.fx;
  Object.assign(fx, { searches: [], panels: [], focused: [], updated: [] });
  const session = structuredClone(window.fxSeed.conversations);
  const listeners = [];
  const notify = (changes) => setTimeout(() => listeners.forEach((fn) => fn(structuredClone(changes), 'session')), 0);
  chrome.storage.session = {
    async get(key) { return key == null ? structuredClone(session) : Object.fromEntries([key].flat().filter((k) => k in session).map((k) => [k, structuredClone(session[k])])); },
    async set(values) { const changes = {}; for (const [k, v] of Object.entries(values)) { changes[k] = { oldValue: session[k], newValue: structuredClone(v) }; session[k] = structuredClone(v); } notify(changes); },
    async remove(keys) { const changes = {}; for (const k of [keys].flat()) if (k in session) { changes[k] = { oldValue: session[k] }; delete session[k]; } notify(changes); },
    onChanged: { addListener: (fn) => listeners.push(fn), removeListener() {} },
  };
  fx.session = session;
  chrome.search = { async query(options) { fx.searches.push(options); } };
  chrome.sidePanel = { open(options) { fx.panels.push(options); return Promise.resolve(); } };
  fx.chatTabs = window.fxSeed.chatTabs.map(tab => ({ url: chrome.runtime.getURL('panel.html?view=chat'), ...tab }));
  chrome.tabs.getCurrent = async () => ({ id: 7, windowId: 1 });
  chrome.tabs.get = async id => structuredClone(fx.chatTabs.find(tab => tab.id === id));
  chrome.tabs.update = async (id, changes) => {
    fx.updated.push([id, changes]);
    if (fx.failNavigation) throw new Error('synthetic navigation failure');
    if (changes.url) location.assign(changes.url);
    return { id, windowId: fx.chatTabs.find(tab => tab.id === id)?.windowId ?? 1 };
  };
  const query = chrome.tabs.query;
  chrome.tabs.query = async (options) => options?.url ? fx.chatTabs.filter(tab => tab.url === options.url) : query(options);
  chrome.windows = {
    async getAll({ populate } = {}) {
      return [1, 2].map(id => ({ id, type: 'normal', ...(populate ? { tabs: fx.chatTabs.filter(tab => tab.windowId === id) } : {}) }));
    },
    async getCurrent() { return { id: 1, state: window.fxSeed.windowState }; },
    async update(id, props) { fx.focused.push([id, props]); return { id }; },
  };
}

const ALL_ON = { glass: true, newTabComposer: true, newTabRecentChats: true, newTabShortcuts: true, personality: 'warm' };
const CHATS = {
  'breezer-conversation-1': [{ role: 'user', text: 'Help me plan my history essay' }, { role: 'assistant', text: 'Start with a clear question about the cause.' }],
  'breezer-conversation-2': [{ role: 'user', text: 'Compare two laptops for school' }, { role: 'assistant', text: 'The lighter one wins for carrying daily.' }],
  'breezer-conversation-8': [{ role: 'user', text: 'From a closed window' }],
};

async function openNewTab(browser, base, { experiments, conversations, chatTabs, windowState, colorScheme = 'light', reducedMotion = 'reduce', video, viewport = { width: 1280, height: 820 } } = {}) {
  const context = await browser.newContext({ viewport, colorScheme, reducedMotion, locale: 'en-US', ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
  await context.addInitScript({ content: `
    if (location.pathname === '/panel.html') {
      (${installPanelFixture})(); (${installPanelAreaEvents})();
      chrome.tabs = { getCurrent: async () => ({ id: 7, windowId: 1 }) };
      if (sessionStorage.getItem('draft-no-model')) testProviders[0].authenticated = false;
      if (sessionStorage.getItem('draft-start-hidden')) Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    } else if (location.pathname === '/newtab.html') {
      (${seedNewTab})(${JSON.stringify({ experiments, conversations, chatTabs, windowState })});
      (${installNewTabFixture})(${JSON.stringify({ view: { ...CONNECTED, organato: { enabled: false } } })});
      (${extendNewTab})();
    }
  ` });
  await context.route('https://example.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Example</title>' }));
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  const errors = collectErrors(page, [], { console: true });
  await page.goto(`${base}/newtab.html`);
  await page.waitForFunction(() => document.documentElement.dataset.loaded === 'true');
  return { page, context, errors };
}

test('the optional clock follows local time and keeps Ask available over the landscape', { skip }, async () => {
  const { page, context, errors } = await openNewTab(await suite.browser(), await suite.base(), {
    experiments: { newTabClock: true, newTabShortcuts: false },
  });
  try {
    await page.evaluate(() => chrome.storage.local.set({ 'theme.artwork.v1': { preset: 'coast', theme: '#365e8c' } }));
    await page.waitForFunction(() => document.documentElement.dataset.look === 'coast');
    const clock = page.locator('#newtab-clock');
    assert.equal(await clock.innerText(), await page.evaluate(() => new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })));
    const fill = () => page.locator('#composer-form').evaluate(el => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3];
    });
    const glossy = await fill();
    await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabClock: true, glassOpacity: 0 } }));
    assert.equal(await fill(), 0);
    await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabClock: true, glassOpacity: 100 } }));
    const opaque = await fill();
    assert.equal(opaque, 255);
    assert.ok(glossy > 0 && glossy < opaque);
    await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabClock: true, glass: false, glassOpacity: 0 } }));
    assert.equal(await fill(), opaque);
    await page.locator('button[data-mode="ask"] svg').click();
    assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'ask');
    await page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabClock: false } }));
    await clock.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('New Tab defaults work alongside optional experiments', { skip, timeout: 120_000 }, async () => {
  const base = await suite.base();
  const browser = await suite.browser();
  // ------------------------------------------------------------ defaults
  {
    const { page, context, errors } = await openNewTab(browser, base);
    const html = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    assert.equal(html.composer, 'on');
    assert.equal(html.personality, undefined);
    // Glass is on by default.
    assert.equal(html.glass, 'glass');
    assert.equal(await page.locator('#composer').isVisible(), true);
    assert.equal(await page.locator('#composer-modes').isVisible(), true);
    await page.waitForFunction(() => document.activeElement?.id === 'composer-input');
    await page.keyboard.type('local library hours');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => fx.searches.length === 1);
    assert.deepEqual(await page.evaluate(() => fx.searches[0]), { text: 'local library hours', tabId: 7 });
    assert.equal(await page.locator('#composer-sites').isVisible(), true);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // ------------------------------------------------------------ all on
  for (const colorScheme of evidenceEnabled ? ['light', 'dark'] : ['light']) {
    const { page, context, errors } = await openNewTab(browser, base, { experiments: ALL_ON, conversations: CHATS, colorScheme });
    await page.locator('#recent-chats-list .recent-chat').first().waitFor();
    assert.equal(await page.locator('.sites-nav').isHidden(), true);
    assert.equal(await page.locator('#composer-sites a').count(), 8);
    assert.deepEqual(await page.locator('.recent-chat-title').allInnerTexts(), ['Help me plan my history essay', 'Compare two laptops for school']);
    assert.deepEqual(await page.locator('.recent-chat-where').allInnerTexts(), ['This window', 'Other window']);
    const html = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    assert.equal(html.glass, 'glass');
    assert.equal(html.personality, 'warm');
    await page.locator('#composer-input').focus();
    await captureScreenshot(page, { path: join(evidence, `newtab-experiments-${colorScheme}.png`) });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // ------------------------------------------------------------ search, address, ask
  {
    const { page, context, errors } = await openNewTab(browser, base, { experiments: ALL_ON, conversations: CHATS });
    const input = page.locator('#composer-input');
    await page.waitForFunction(() => document.activeElement?.id === 'composer-input');
    await page.keyboard.type('rain radar sydney');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => fx.searches.length === 1);
    assert.deepEqual(await page.evaluate(() => fx.searches[0]), { text: 'rain radar sydney', tabId: 7 });

    await page.getByRole('radio', { name: 'Ask Breezer' }).click();
    assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'ask');
    await page.evaluate(() => localStorage.setItem('breezer.newtab.mode', 'ask'));
    const freshTab = await context.newPage();
    await freshTab.goto(`${base}/newtab.html`);
    await freshTab.getByRole('radio', { name: 'Search', checked: true }).waitFor();
    await freshTab.waitForFunction(() => document.activeElement?.id === 'composer-input');
    await freshTab.close();
    assert.equal(await page.locator('#composer-style').innerText(), 'Warm replies');
    await page.evaluate(() => { fx.failNavigation = true; });
    await input.fill('Summarise what I should revise tonight');
    await page.getByRole('button', { name: 'Ask Breezer AI', exact: true }).click();
    await page.waitForFunction(() => fx.updated.length + fx.panels.length > 0);
    assert.deepEqual(await page.evaluate(() => fx.panels), [], 'Ask should not open the sidebar');
    await page.locator('#composer-status[data-state="error"]').waitFor();
    assert.equal(await input.inputValue(), 'Summarise what I should revise tonight');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('breezer-handoff-7')), null);
    assert.deepEqual(await page.evaluate(() => fx.updated), [[7, { url: `${base}/panel.html?view=chat` }]]);

    await page.locator('.recent-chat').nth(1).click();
    await page.waitForFunction(() => fx.panels.length === 1 && fx.focused.length === 1);
    assert.deepEqual(await page.evaluate(() => [fx.panels[0], fx.focused[0]]), [{ windowId: 2 }, [2, { focused: true }]]);

    await page.evaluate(() => {
      fx.failNavigation = false;
      sessionStorage.setItem('draft-start-hidden', 'true');
    });
    await Promise.all([page.waitForURL('**/panel.html?view=chat'), input.press('Enter')]);
    await page.getByRole('button', { name: /GPT-6.1 Sol/ }).waitFor();
    assert.equal(await page.evaluate(() => sent.some(message => message.type === 'chat')), false);
    assert.ok(await page.evaluate(() => sessionStorage.getItem('breezer-handoff-7')));
    await page.evaluate(() => {
      sessionStorage.removeItem('draft-start-hidden');
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => sent.some(message => message.type === 'chat'));
    assert.equal(context.pages().length, 1, 'Ask reuses its browser tab');
    assert.equal(await page.locator('html').getAttribute('data-full-chat'), 'true');
    const request = await page.evaluate(() => sent.find(message => message.type === 'chat'));
    assert.equal(request.message, 'Summarise what I should revise tonight');
    assert.equal(request.includeContext, false);
    assert.equal(request.control, false);
    await page.evaluate(id => {
      emit({ type: 'status', providers: testProviders });
      emit({ type: 'delta', id, text: 'Review your history outline.' });
      emit({ type: 'complete', id });
    }, request.id);
    await page.getByText('Review your history outline.', { exact: true }).waitFor();
    await page.evaluate(() => emit({ type: 'status', providers: testProviders }));
    assert.equal(await page.evaluate(() => sent.filter(message => message.type === 'chat').length), 1);
    await page.waitForFunction(() => testStorage.session['breezer-full-conversation-tab-7']?.length === 2);
    await page.evaluate(() => sessionStorage.setItem('breezer-fixture-session', JSON.stringify(testStorage.session)));
    await page.reload();
    await page.getByRole('button', { name: /GPT-6.1 Sol/ }).waitFor();
    await page.getByText('Review your history outline.', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sent.some(message => message.type === 'chat')), false);
    await page.goBack({ waitUntil: 'commit' });
    await page.locator('#composer-input').waitFor();
    assert.equal(await input.inputValue(), '');

    await page.evaluate(() => sessionStorage.setItem('draft-no-model', 'true'));
    await page.getByRole('radio', { name: 'Ask Breezer' }).click();
    await input.fill('A question to keep when signed out');
    await Promise.all([page.waitForURL('**/panel.html?view=chat'), input.press('Enter')]);
    await page.waitForFunction(() => document.querySelector('.panel').dataset.accountState === 'signed-out');
    assert.equal(await page.locator('#prompt').inputValue(), 'A question to keep when signed out');
    assert.equal(await page.locator('#prompt').isVisible(), true);
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('#composer-input')?.value === 'A question to keep when signed out');
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('breezer-handoff-7'))), { prompt: 'A question to keep when signed out' });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#composer-input').value === 'A question to keep when signed out');
    await input.fill('My edited draft');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#composer-input').value === 'My edited draft');
    await page.evaluate(() => sessionStorage.removeItem('draft-no-model'));
    await page.goForward({ waitUntil: 'commit' });
    await page.getByRole('button', { name: /GPT-6.1 Sol/ }).waitFor();
    assert.equal(await page.evaluate(() => sent.some(message => message.type === 'chat')), false, 'Back reclaimed the question');
    await page.locator('#send').click();
    assert.deepEqual(await page.evaluate(() => sent.filter(message => message.type === 'chat').map(message => message.message)), ['My edited draft']);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('breezer-handoff-7')), null);
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('#composer-input')?.value === '');

    await page.evaluate(() => sessionStorage.setItem('draft-no-model', 'true'));
    for (const clearFirst of [true, false]) {
      await page.getByRole('radio', { name: 'Ask Breezer' }).click();
      await input.fill('A draft to discard');
      await Promise.all([page.waitForURL('**/panel.html?view=chat'), input.press('Enter')]);
      await page.waitForFunction(() => document.querySelector('.panel').dataset.accountState === 'signed-out');
      await page.goBack({ waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelector('#composer-input')?.value === 'A draft to discard');
      if (clearFirst) await input.clear();
      await page.getByRole('radio', { name: 'Search' }).click();
      if (!clearFirst) await input.clear();
      await input.fill('a separate search query');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('breezer-handoff-7')), null);
      await page.goForward({ waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelector('.panel')?.dataset.accountState === 'signed-out');
      assert.equal(await page.locator('#prompt').inputValue(), '');
      await page.goBack({ waitUntil: 'commit' });
    }

    await page.getByRole('radio', { name: 'Search' }).click();
    await input.fill('example.com');
    await Promise.all([page.waitForURL('https://example.com/'), input.press('Enter')]);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // ------------------------------------------------------------ fullscreen and live changes
  {
    const { page, context } = await openNewTab(browser, base, { experiments: { glass: true }, windowState: 'fullscreen' });
    await page.waitForFunction(() => document.documentElement.dataset.glass === 'solid');
    await context.close();
    const live = await openNewTab(browser, base, {});
    await live.page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabComposer: true, personality: 'direct' } }));
    await live.page.waitForFunction(() => document.documentElement.dataset.composer === 'on' && document.documentElement.dataset.personality === 'direct');
    assert.equal(await live.page.locator('#composer').isVisible(), true);
    for (const opacity of [28, 74]) {
      await live.page.evaluate(value => chrome.storage.local.set({ breezerExperiments: { newTabComposer: true, glass: true, glassOpacity: value } }), opacity);
      await live.page.waitForFunction(value => document.documentElement.style.getPropertyValue('--glass-opacity') === `${value}%`, opacity);
      const alpha = await live.page.locator('#composer-form').evaluate(form => {
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.fillStyle = getComputedStyle(form).backgroundColor;
        canvas.fillRect(0, 0, 1, 1);
        return canvas.getImageData(0, 0, 1, 1).data[3];
      });
      assert.ok(Math.abs(alpha - 255 * opacity / 100) <= 1);
    }
    await live.page.evaluate(() => chrome.storage.local.set({ breezerExperiments: { newTabComposer: false } }));
    await live.page.waitForFunction(() => !document.documentElement.dataset.composer && !document.documentElement.dataset.personality);
    assert.equal(await live.page.locator('.sites-nav').isVisible(), true);
    await live.context.close();
  }

  // ------------------------------------------------------------ personality looks
  for (const personality of evidenceEnabled ? ['concise', 'warm', 'tutor', 'direct'] : []) {
    const { page, context } = await openNewTab(browser, base, { experiments: { newTabComposer: true, newTabShortcuts: true, personality }, viewport: { width: 1100, height: 620 } });
    await page.locator('#composer-sites li').first().waitFor();
    await page.getByRole('radio', { name: 'Ask Breezer' }).click();
    await captureScreenshot(page, { path: join(evidence, `newtab-personality-${personality}.png`) });
    await context.close();
  }

  // ------------------------------------------------------------ narrow
  {
    const { page, context } = await openNewTab(browser, base, { experiments: ALL_ON, conversations: CHATS, viewport: { width: 390, height: 780 } });
    await page.locator('#recent-chats-list .recent-chat').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await captureScreenshot(page, { path: join(evidence, 'newtab-experiments-narrow.png') });
    await context.close();
  }

  // ------------------------------------------------------------ mode switch animation
  {
    const video = evidenceEnabled ? join(evidence, 'video-tmp') : undefined;
    const { page, context } = await openNewTab(browser, base, { experiments: { ...ALL_ON, glass: false }, conversations: CHATS, reducedMotion: 'no-preference', video });
    const pause = ms => video && page.waitForTimeout(ms);
    await pause(500);
    for (let round = 0; round < 3; round++) {
      await page.getByRole('radio', { name: 'Ask Breezer' }).click();
      await pause(600);
      await page.getByRole('radio', { name: 'Search' }).click();
      await pause(600);
    }
    const thumb = await page.locator('.composer-thumb').evaluate((node) => getComputedStyle(node).transitionDuration);
    assert.match(thumb, /0\.22s/);
    const path = await page.video()?.path();
    await context.close();
    if (path) await rename(path, join(evidence, 'newtab-mode-switch.webm'));
  }
});

test('New Tab recents return to the exact live chat tab', { skip, timeout: 30_000 }, async () => {
  const base = await suite.base();
  const browser = await suite.browser();
  const { page, context, errors } = await openNewTab(browser, base, {
    experiments: ALL_ON,
    chatTabs: [{ id: 17, windowId: 1 }, { id: 20, windowId: 2 }],
    conversations: {
      ...CHATS,
      'breezer-full-conversation-tab-17': [{ role: 'user', text: 'Same-window chat', lastActivity: 1 }],
      'breezer-full-conversation-tab-20': [{ role: 'user', text: 'Other-window chat', lastActivity: 2 }],
    },
  });
  await page.getByRole('button', { name: /Same-window chat/ }).click();
  await page.waitForFunction(() => fx.updated.length === 1);
  await page.getByRole('button', { name: /Other-window chat/ }).click();
  await page.waitForFunction(() => fx.focused.length === 1);
  assert.deepEqual(await page.evaluate(() => [fx.updated, fx.focused, fx.panels]), [
    [[17, { active: true }], [20, { active: true }]], [[2, { focused: true }]], [],
  ]);
  await page.evaluate(() => { fx.chatTabs[1].url = 'https://example.com/'; });
  await page.getByRole('button', { name: /Other-window chat/ }).click();
  await page.locator('#composer-status[data-state="error"]').waitFor();
  await page.getByRole('button', { name: /Other-window chat/ }).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => fx.updated.length), 2, 'a stale chat row never focuses an unrelated page');
  assert.deepEqual(errors, []);
  await context.close();
});

test('Settings places former experiments in their categories, keeps the clock in Experiments, gates native glass and personality looks', { skip, timeout: 90_000 }, async () => {
  const base = `${await suite.base()}/workspace.html`;
  const browser = await suite.browser();
  const open = async ({ nativeGlass, failGlass = false, colorMode = 'light', video, experiments } = {}) => {
    const viewport = { width: 1200, height: 900 };
    const context = await browser.newContext({ viewport, colorScheme: colorMode, reducedMotion: video ? 'no-preference' : 'reduce', ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
    await context.addInitScript(({ nativeGlass }) => {
      if (localStorage.getItem('fx-appearance')) return;
      localStorage.setItem('fx-appearance', JSON.stringify({
        layout: 'sidebar', sidebarMode: 'expanded', theme: 'mint', colorMode: 'system', showBookmarks: true, sidebarWidth: 240, sidebarFontSize: 15,
        centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true, alwaysShowSidebar: false, alwaysShowTopBar: true,
        themeCanRestore: true, ...(nativeGlass === undefined ? {} : { nativeGlass }),
      }));
    }, { nativeGlass });
    await context.addInitScript(installSettingsFixture, { colorMode, theme: 'mint' });
    await context.addInitScript(() => { chrome.breezerPrivate.openTabContainer = () => {}; });
    if (experiments) await context.addInitScript((value) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); chrome.storage.local.set({ breezerExperiments: value }); } }, experiments);
    if (failGlass) await context.addInitScript(() => {
      const set = chrome.breezerPrivate.setAppearance;
      chrome.breezerPrivate.setAppearance = async (patch) => { if ('nativeGlass' in patch) throw new Error('The window material could not change.'); return set(patch); };
    });
    const page = await context.newPage();
    const errors = collectErrors(page);
    await page.goto(`${base}#/settings/experiments`);
    await page.locator('#experiments-heading').waitFor({ state: 'attached' });
    return { page, context, errors };
  };
  const go = async (page, category) => { await page.evaluate((c) => { location.hash = `#/settings/${c}`; }, category); await page.locator(`.settings-page[data-page="${category}"]:not([hidden])`).waitFor(); };
  const record = (page) => page.evaluate(() => fx.local.breezerExperiments);
  {
    const { page, context, errors } = await open({ nativeGlass: false });
    assert.equal(await page.locator('.nav-item[aria-current="page"]').innerText(), 'Experiments');
    // Experiments holds only the clock, and it starts off.
    const toggles = page.locator('#experiments-settings input.toggle');
    assert.deepEqual(await toggles.evaluateAll(nodes => nodes.map(node => [node.id, node.checked])), [['experiment-newTabClock', false]]);
    await captureScreenshot(page, { path: join(evidence, 'settings-experiments-default.png'), fullPage: true });
    await page.getByLabel('New Tab clock').check();
    await page.waitForFunction(() => fx.local.breezerExperiments?.newTabClock === true);
    // The fixture has no extension service worker. Exercise its real startup sync.
    await page.evaluate(async () => (await import('./experiments.js')).installNativeAddressExperiments(chrome));
    assert.equal(await page.evaluate(() => fx.appearance.nativeGlass), true);

    await go(page, 'appearance');
    const glassOpacity = page.getByRole('slider', { name: 'Glass opacity' });
    assert.equal(await page.getByLabel('Glossy glass').isChecked(), true);
    assert.equal(await glassOpacity.inputValue(), '67');
    assert.match(await page.locator('[data-experiment-row="glass"] small').innerText(), /Translucent window/);
    await captureScreenshot(page, { path: join(evidence, 'settings-appearance-glass.png'), fullPage: true });
    await glassOpacity.press('Home');
    await page.waitForFunction(() => fx.local.breezerExperiments?.glassOpacity === 0);
    await glassOpacity.press('End');
    await page.waitForFunction(() => fx.local.breezerExperiments?.glassOpacity === 100);

    await go(page, 'layout');
    for (const label of ['Address search in the sidebar', 'Space dock']) assert.equal(await page.getByLabel(label).isChecked(), true);
    await page.getByLabel('Space dock').uncheck();
    await page.waitForFunction(() => fx.local.breezerExperiments?.spaceDock === false);
    assert.equal(await page.getByLabel('Tab containers').isChecked(), false);
    await captureScreenshot(page, { path: join(evidence, 'settings-layout-sidebar-tools.png'), fullPage: true });
    await page.getByLabel('Tab containers').check();
    await page.waitForFunction(() => fx.local.breezerExperiments?.tabContainers === true);

    await go(page, 'newtab');
    for (const label of ['Search and ask box', 'Recent conversations', 'Site shortcuts']) assert.equal(await page.getByLabel(label).isChecked(), true);
    await page.getByLabel('Search and ask box').uncheck();
    await page.waitForFunction(() => fx.local.breezerExperiments?.newTabComposer === false);
    assert.equal(await page.getByLabel('Site shortcuts').isDisabled(), true);
    await page.getByLabel('Search and ask box').check();
    await page.waitForFunction(() => fx.local.breezerExperiments?.newTabComposer === true);

    await go(page, 'assistant');
    assert.equal(await page.locator('[role="radio"][aria-checked="true"]', { hasText: 'Standard' }).count(), 1);
    await page.getByRole('button', { name: 'Clear' }).waitFor();
    await page.getByRole('radio', { name: 'Tutor' }).click();
    await page.getByText('Browser colors changed to match.', { exact: false }).waitFor();
    assert.equal((await record(page)).personality, 'tutor');
    assert.equal(await page.evaluate(() => fx.appearance.theme), '#2d6b5a');
    await captureScreenshot(page, { path: join(evidence, 'settings-assistant-personality.png'), fullPage: true });
    await page.getByRole('radio', { name: 'Standard' }).click();
    await page.getByText('Your previous browser colors are back.').waitFor();
    assert.equal(await page.evaluate(() => fx.appearance.theme), 'mint');

    // Only explicit choices are stored.
    assert.deepEqual(await record(page), { version: 2, newTabClock: true, glassOpacity: 100, spaceDock: false, tabContainers: true, newTabComposer: true, personality: 'off' });
    for (const [query, title] of [['personality', /^Style$/], ['glass opacity', /^Glass opacity$/], ['space dock', /^Space dock$/], ['containers', /^Tab containers$/], ['clock', /^New Tab clock$/]]) {
      await page.locator('#settings-search').fill(query);
      await page.locator('#settings-results .result-title', { hasText: title }).first().waitFor();
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  {
    // Hold a worker read while Settings requests solid glass. The user's
    // change must finish last, even when the worker captured an old record.
    const { page, context } = await open({ nativeGlass: false });
    await go(page, 'appearance');
    await page.evaluate(async () => {
      const { installNativeAddressExperiments } = await import('./experiments.js');
      const bridge = chrome.breezerPrivate, get = bridge.getAppearance;
      const captured = Promise.withResolvers(), resume = Promise.withResolvers();
      bridge.getAppearance = async () => {
        bridge.getAppearance = get;
        const snapshot = await get();
        captured.resolve();
        await resume.promise;
        return snapshot;
      };
      window.finishStartup = resume.resolve;
      window.startup = installNativeAddressExperiments(chrome);
      await captured.promise;
    });
    await page.getByLabel('Glossy glass').uncheck();
    await page.evaluate(() => { finishStartup(); return startup; });
    await page.waitForFunction(() => fx.local.breezerExperiments?.glass === false);
    assert.equal(await page.evaluate(() => fx.appearance.nativeGlass), false);
    await context.close();
  }
  {
    // A saved choice of solid glass stays, and the native material is left alone.
    const { page, context } = await open({ nativeGlass: false, experiments: { version: 1, glass: false, glassOpacity: 66, sidebarSearch: false, newTabComposer: true, newTabRecentChats: true, newTabShortcuts: true, spaceDock: false, personality: 'off' } });
    await go(page, 'appearance');
    await page.waitForFunction(() => document.getElementById('experiment-glass')?.checked === false);
    assert.equal(await page.getByRole('slider', { name: 'Glass opacity' }).isDisabled(), true);
    await go(page, 'layout');
    assert.equal(await page.getByLabel('Space dock').isChecked(), false);
    assert.equal(await page.evaluate(() => fx.calls.some(([, patch]) => patch && 'nativeGlass' in patch)), false);
    await context.close();
  }
  {
    // Without native glass the description says so and nothing native is called.
    const { page, context } = await open({ colorMode: 'dark' });
    await go(page, 'appearance');
    assert.match(await page.locator('[data-experiment-row="glass"] small').innerText(), /keeps the window frame solid/);
    await page.getByLabel('Glossy glass').uncheck();
    await page.waitForFunction(() => fx.local.breezerExperiments?.glass === false);
    assert.equal(await page.evaluate(() => fx.calls.some(([, patch]) => patch && 'nativeGlass' in patch)), false);
    await captureScreenshot(page, { path: join(evidence, 'settings-appearance-dark.png'), fullPage: true });
    await context.close();
  }
  {
    // A failed native change keeps the saved setting and says why.
    const { page, context } = await open({ nativeGlass: true, failGlass: true });
    await go(page, 'appearance');
    await page.getByLabel('Glossy glass').click();
    await page.getByText('The window material could not change.', { exact: false }).waitFor();
    assert.equal(await page.getByLabel('Glossy glass').isChecked(), true);
    assert.equal((await record(page))?.glass, undefined);
    await context.close();
  }
  if (evidenceEnabled) {
    const dir = join(evidence, 'video-tmp');
    const { page, context } = await open({ nativeGlass: false, video: dir });
    await page.waitForTimeout(400);
    await page.getByLabel('New Tab clock').check(); await page.waitForTimeout(450);
    await go(page, 'assistant');
    for (const name of ['Brief', 'Warm', 'Tutor', 'Direct', 'Standard']) { await page.getByRole('radio', { name }).click(); await page.waitForTimeout(500); }
    const path = await page.video().path();
    await context.close();
    await rename(path, join(evidence, 'settings-experiments.webm'));
  }
});

test('a hidden New Tab defers chat updates and reads the latest conversations once on return', { skip }, async t => {
  const { page, context, errors } = await openNewTab(await suite.browser(), await suite.base(),
    { experiments: ALL_ON, conversations: CHATS });
  t.after(() => context.close());
  await page.locator('.recent-chat').first().waitFor();
  await page.evaluate(async () => {
    const getAll = chrome.windows.getAll;
    fx.scans = 0;
    chrome.windows.getAll = (...args) => { fx.scans++; return getAll(...args); };
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    for (const text of ['First change', 'Latest change']) {
      await chrome.storage.session.set({ 'breezer-conversation-1': [{ role: 'user', text }] });
    }
    // Wait for both storage notifications in the fixture.
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  assert.equal(await page.evaluate(() => fx.scans), 0);
  assert.equal(await page.locator('.recent-chat').count(), 0);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByText('Latest change', { exact: true }).first().waitFor({ timeout: 4000 });
  assert.equal(await page.evaluate(() => fx.scans), 1);
  assert.deepEqual(errors, []);
});
