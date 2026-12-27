import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { CONNECTED, installFixture } from './newtab-browser-fixture.mjs';

const suite = browserSuite();
const visibility = (page, hidden) => page.evaluate(value => {
  Object.defineProperty(document, 'hidden', { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
function fixture() {
  fx.actions = [];
  const record = name => async (...args) => { fx.actions.push([name, ...args]); };
  chrome.tabs.getCurrent = async () => ({ id: 7, windowId: 1 });
  chrome.tabs.query = async () => [
    { id: 7, windowId: 1, title: 'New Tab' },
    { id: 3, windowId: 2, title: 'Notes', url: 'https://docs.test/path/notes', lastAccessed: 10, pinned: true },
    { id: 8, windowId: 2, title: 'Calendar', url: 'https://calendar.test/' },
    { id: 4, windowId: 1, title: 'Inbox', url: 'https://mail.test/', lastAccessed: 6 },
  ];
  chrome.tabs.update = record('tab');
  chrome.tabs.create = record('create');
  chrome.windows = { update: record('window') };
  chrome.sidePanel = { open: record('panel') };
  chrome.breezerPrivate = {
    toggleSplitView: record('split'), setAppearance: record('layout'), showExtensionsMenu: record('menu'),
    queryOmnibox: async ({ text }) => ({ revision: 33, done: true, matches: [
      { kind: 'search', contents: text, isDefault: true, fillIntoEdit: text },
      { kind: 'url', contents: 'Native', fillIntoEdit: 'native.test', url: 'https://native.test/' },
    ] }),
    openOmnibox: record('native'),
  };
  chrome.storage.sync = {
    async get() { return JSON.parse(localStorage.getItem('sync') || '{}'); },
    async set(value) { localStorage.setItem('sync', JSON.stringify(value)); },
  };
  void chrome.storage.local.set({ 'workspace.v1': { version: 1, spaces: [
    { id: 'space', name: 'School', pinned: [{ kind: 'folder', name: 'Projects', id: 'projects', children: [] }] },
  ] } });
}

async function open(run) {
  const base = await suite.base();
  const context = await (await suite.browser()).newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    await context.addInitScript({ content: `(${installFixture})(${JSON.stringify({ view: CONNECTED, experiments: { newTabComposer: true } })}); (${fixture})();` });
    const page = await context.newPage();
    const errors = collectErrors(page);
    page.setDefaultTimeout(5000);
    await page.goto(base + '/newtab.html');
    const input = page.locator('#composer-input'), rows = page.locator('#composer-suggestions li');
    await page.locator('#command-options').click();
    assert.equal(await page.locator('#command-enabled').isChecked(), false);
    await page.locator('#command-enabled').check();
    await page.locator('#command-pins').uncheck();
    await page.locator('#command-done').click();
    await rows.first().waitFor();
    assert.equal(await input.evaluate(el => el === document.activeElement), true);
    await run(page, input, rows);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

test('empty results, typed pins, keyboard actions, cancellation and folder filing', { skip }, () => open(async (page, input, rows) => {
  assert.match(await rows.first().textContent(), /Inbox/);
  assert.doesNotMatch((await rows.allTextContents()).join(), /Notes/);
  await input.fill('@notes');
  await input.press('Control+Shift+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://docs.test/path/notes');
  await input.press('Escape');
  assert.deepEqual(await page.evaluate(() => fx.actions), []);
  for (const query of ['@notes', '> horizontal', '> vertical', '> split', '> side panel', '> profile', '> popup', '> manage extensions']) {
    await input.fill(query);
    await input.press('Enter');
  }
  assert.deepEqual(await page.evaluate(() => fx.actions), [
    ['tab', 3, { active: true }], ['window', 2, { focused: true }], ['layout', { layout: 'top' }], ['layout', { layout: 'sidebar' }],
    ['split', 4], ['panel', { windowId: 1 }], ['tab', 7, { url: 'chrome://settings/manageProfile' }],
    ['menu'], ['tab', 7, { url: 'chrome://extensions/' }],
  ]);
  await input.fill('> projects');
  await input.press('Enter');
  await input.fill('Save Inbox');
  await input.press('Enter');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('shortcut-fixture'))['workspace.v1'].spaces[0].pinned[0].children.length === 1);
  await input.press('Escape');
  assert.equal(await input.inputValue(), '');
}));

test('tab commands need a verb, close tabs and bring other-window tabs here', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(() => {
    chrome.tabs.get = async id => (await chrome.tabs.query()).find(tab => tab.id === id);
    chrome.tabs.remove = async id => fx.actions.push(['remove', id]);
    chrome.tabs.move = async (id, to) => fx.actions.push(['move', id, to]);
  });
  await input.fill('inbox');
  assert.doesNotMatch((await rows.allTextContents()).join(), /Close Inbox/);
  await input.fill('close inbox');
  assert.doesNotMatch((await rows.allTextContents()).join(), /Close InboxClose tab/);
  await input.fill('> close inbox');
  assert.match((await rows.allTextContents()).join(), /Close InboxClose tab/);
  await input.fill('> move');
  assert.match((await rows.allTextContents()).join(), /Move Calendar here/);
  assert.doesNotMatch((await rows.allTextContents()).join(), /Move Notes here/);
  if (process.env.BREEZER_COMMAND_EVIDENCE) await page.screenshot({ path: process.env.BREEZER_COMMAND_EVIDENCE });
  await input.fill('move inbox');
  assert.doesNotMatch((await rows.allTextContents()).join(), /Move Inbox here/);
  for (const query of ['> close inbox', '> move calendar']) {
    await input.fill(query);
    await input.press('Enter');
  }
  await page.waitForFunction(() => fx.actions.length === 3);
  await input.fill('> close inbox');
  await page.evaluate(() => {
    const target = chrome.tabs.get;
    let navigated = false;
    chrome.tabs.getCurrent = async () => {
      navigated = true;
      return { id: 7, windowId: 1 };
    };
    chrome.tabs.get = id => navigated ? Promise.resolve({ id, windowId: 1, url: 'https://changed.test/' }) : target(id);
  });
  await input.press('Enter');
  await page.waitForFunction(() => document.body.textContent.includes('Tab changed. Search again.'));
  assert.deepEqual(await page.evaluate(() => fx.actions), [
    ['remove', 4], ['move', 8, { windowId: 1, index: -1 }], ['tab', 8, { active: true }],
  ]);
}));

test('profile commands use native slots only in a regular window', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(() => {
    chrome.extension = { inIncognitoContext: false };
    chrome.breezerPrivate.switchProfile = async n => fx.actions.push(['profile', n]);
  });
  for (const command of ['profile 3', 'next profile', 'previous profile']) {
    await input.fill('> ' + command);
    await input.press('Enter');
  }
  assert.deepEqual(await page.evaluate(() => fx.actions), [['profile', 3], ['profile', 0], ['profile', -1]]);
  await page.evaluate(() => { chrome.extension.inIncognitoContext = true; });
  await input.fill('> profile 3');
  assert.doesNotMatch((await rows.allTextContents()).join(), /Switch to profile/);
}));

test('keyword sync, path editing, email ranking, native result identity and Ask', { skip }, () => open(async (page, input, rows) => {
  await page.locator('#command-options').click();
  await page.locator('#command-first').check();
  await page.fill('#command-keyword', 'docs');
  await page.fill('#command-template', 'https://docs.test/?q={q}');
  await page.click('#command-site button');
  await page.reload();
  await rows.first().waitFor();
  await input.fill('docs');
  await input.press('Tab');
  assert.equal(await input.inputValue(), 'docs ');
  await input.pressSequentially('a & b');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://docs.test/?q=a%20%26%20b' }]);
  await input.fill('docs.test/');
  await input.pressSequentially('p');
  assert.equal(await input.inputValue(), 'docs.test/path/');
  await input.press('Backspace');
  assert.equal(await input.inputValue(), 'docs.test/p');
  await input.fill('me@domain.test');
  assert.match(await rows.first().textContent(), /domain.testOpen domain/);
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['native', { text: 'me@domain.test', revision: 33, index: 0 }]);
  await input.fill('notes');
  assert.match(await rows.first().textContent(), /Switch to tab/);
  await input.press('Tab');
  assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'ask');
  assert.equal(await rows.count(), 0);
}));

test('Wikipedia requires local consent, ignores late data and never supplies navigation URLs', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(() => {
    fx.pending = [];
    window.fetch = (url, options) => new Promise(resolve => fx.pending.push({
      url, options, finish: title => resolve({ ok: true, json: async () => ['', [title], [], ['javascript:1']] }),
    }));
  });
  await input.fill('!w no consent');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => fx.pending.length), 0);
  await page.locator('#command-options').click();
  await page.locator('#command-remote').check();
  await page.locator('#command-done').click();
  await input.fill('!w old');
  await page.waitForFunction(() => fx.pending.length === 1);
  await input.fill('!w new');
  await page.waitForFunction(() => fx.pending.length === 2);
  assert.equal(await page.evaluate(() => fx.pending[0].options.signal.aborted), true);
  await page.evaluate(() => { fx.pending[1].finish('New title'); fx.pending[0].finish('Old title'); });
  await rows.nth(1).waitFor();
  assert.match(await rows.nth(1).textContent(), /New title/);
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://en.wikipedia.org/wiki/New%20title' }]);
}));

test('small screens fit the settings and typed rows, deleting a keyword restores normal search', { skip }, () => open(async (page, input, rows) => {
  await page.setViewportSize({ width: 320, height: 580 });
  await page.click('#command-options');
  await page.fill('#command-keyword', 'home');
  await page.fill('#command-template', 'https://example.test/');
  await page.click('#command-site button');
  const dialog = page.locator('#command-settings');
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.getByRole('button', { name: 'Remove home' }).click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('sync'))['commandSites.v1']), []);
  await page.click('#command-done');
  await input.fill('home');
  assert.equal(await rows.first().getAttribute('data-kind'), 'search');
  await input.fill('>');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.BREEZER_TEST_EVIDENCE === '1') await page.screenshot({ path: '/tmp/breezer-command-bar-narrow.png' });
  await page.click('#command-options');
  await page.uncheck('#command-enabled');
  await page.click('#command-done');
  await page.waitForFunction(() => !document.documentElement.dataset.commands);
  assert.equal(await page.locator('#command-guide').isHidden(), true);
  await input.fill('maps Sydney');
  assert.equal(await rows.first().getAttribute('data-kind'), 'search');
}));

test('plugin links load on search, identify their source and recheck approval before opening', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(async () => {
    fx.plugin = { id: 'daybook', name: 'Daily', version: '1', actions: [
      { label: 'Weather', url: 'https://forecast.test/today' },
    ] };
    fx.approve = current => ({ current, approval: JSON.stringify(current) });
    await chrome.storage.local.set({ 'sidebar.plugins.v1': [
      fx.approve(fx.plugin), { current: { ...fx.plugin, id: 'off', name: 'Disabled' }, approval: null },
      fx.approve({ ...fx.plugin, id: 'bad', actions: [{ label: 'Unsafe', url: 'javascript:alert(1)' }] }),
    ] });
  });
  await input.fill('@inbox');
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.endsWith('/sidebar-plugins.js'))), false);
  await input.fill('> plugin');
  const weather = rows.filter({ hasText: /WeatherPlugin/ });
  await weather.waitFor();
  assert.equal(await rows.count(), 1);
  assert.match(await weather.textContent(), /WeatherPlugin · Daily · forecast\.test/);
  await input.fill('daily weather');
  await weather.waitFor();
  assert.equal(await rows.first().getAttribute('data-kind'), 'search');
  assert.deepEqual(await page.evaluate(() => fx.actions), []);
  await input.fill('> forecast');
  await input.press('Enter');
  await page.waitForFunction(() => fx.actions.length === 1);
  await input.fill('> daybook');
  await weather.waitFor();
  await page.evaluate(() => chrome.storage.local.set({ 'sidebar.plugins.safeMode': true }));
  await weather.waitFor({ state: 'detached' });
  await page.evaluate(() => chrome.storage.local.set({ 'sidebar.plugins.safeMode': false }));
  await weather.waitFor();
  // Simulate a newer approval in storage before the change notification arrives.
  await page.evaluate(() => {
    const get = chrome.storage.local.get;
    chrome.storage.local.get = async key => [key].flat().includes('sidebar.plugins.v1')
      ? { 'sidebar.plugins.v1': [fx.approve({ ...fx.plugin, version: '2' })] } : get(key);
  });
  await weather.click();
  await page.locator('#composer-status').filter({ hasText: 'Plugin changed or disabled' }).waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => fx.actions), [['create', { url: 'https://forecast.test/today' }]]);
}));

test('plugin searches share one read until consent changes and stay idle while hidden or disabled', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(async () => {
    const key = 'sidebar.plugins.v1';
    const get = chrome.storage.local.get;
    fx.reads = 0;
    chrome.storage.local.get = keys => {
      if ([keys].flat().includes(key)) fx.reads++;
      return get(keys);
    };
    fx.replace = label => {
      const current = { id: 'kit', name: 'Tools', version: '1', actions: [{ label, url: 'https://kit.test/' }] };
      return chrome.storage.local.set({ [key]: [{ current, approval: JSON.stringify(current) }] });
    };
    fx.hide = hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    await fx.replace('Original');
  });
  await input.fill('> plugin');
  await rows.filter({ hasText: 'Original' }).waitFor();
  await input.pressSequentially(' tools');
  assert.equal(await page.evaluate(() => fx.reads), 1);
  await page.evaluate(() => fx.replace('Updated'));
  await rows.filter({ hasText: 'Updated' }).waitFor();
  await page.evaluate(async () => {
    fx.hide(true);
    await fx.replace('Hidden');
  });
  assert.equal(await page.evaluate(() => fx.reads), 2);
  await page.evaluate(() => fx.hide(false));
  await rows.filter({ hasText: 'Hidden' }).waitFor();
  await page.click('#command-options');
  await page.uncheck('#command-enabled');
  await page.click('#command-done');
  await page.evaluate(() => fx.replace('Disabled'));
  await input.fill('> plugin');
  assert.equal(await page.evaluate(() => fx.reads), 3);
  assert.equal(await rows.filter({ hasText: 'Disabled' }).count(), 0);
}));

test('hiding drops streamed rows, restores the draft and refreshes typed results', { skip }, () => open(async (page, input, rows) => {
  await page.evaluate(() => {
    chrome.breezerPrivate.queryOmnibox = async ({ text }) => {
      if (!text) fx.stopped = true;
      return { revision: 1, done: !text, matches: text ? [
        { kind: 'url', contents: 'Inbox completion', fillIntoEdit: 'inbox.test', isDefault: true, inlineAutocompletion: 'nbox.test' },
      ] : [] };
    };
    chrome.breezerPrivate.nextOmniboxResult = () => new Promise(resolve => { fx.finish = resolve; });
  });
  await input.pressSequentially('i');
  await page.waitForFunction(() => fx.finish && document.querySelector('#composer-input').value === 'inbox.test');
  await visibility(page, true);
  assert.equal(await rows.count(), 0);
  assert.equal(await input.inputValue(), 'i');
  assert.equal(await page.evaluate(() => fx.stopped), true);
  await page.evaluate(() => fx.finish({ done: true, revision: 2, matches: [{ kind: 'search', contents: 'Stale reply' }] }));
  assert.equal(await rows.count(), 0);

  await page.evaluate(() => {
    chrome.tabs.query = () => new Promise(resolve => { fx.restoreTabs = resolve; });
    chrome.breezerPrivate.queryOmnibox = async ({ text }) => ({ done: true, revision: 3, matches: [{ kind: 'search', contents: text, fillIntoEdit: text }] });
    chrome.breezerPrivate.openOmnibox = request => new Promise(resolve => {
      fx.actions.push(['native', request]);
      fx.finishOpen = resolve;
    });
    chrome.tabs.update = async (...args) => {
      fx.actions.push(['tab', ...args]);
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  await visibility(page, false);
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions), [['native', { text: 'i' }]]);
  await page.evaluate(() => fx.restoreTabs([{ id: 12, windowId: 1, title: 'Incoming', url: 'https://fresh.test/' }]));
  await rows.filter({ hasText: 'Incoming' }).waitFor();
  assert.equal(await input.inputValue(), 'i');
  await page.evaluate(() => fx.finishOpen());
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions), [
    ['native', { text: 'i' }], ['tab', 12, { active: true }],
  ]);
}));

test('a selected folder resumes with fresh children after a failed workspace read', { skip }, () => open(async (page, input, rows) => {
  await input.fill('> projects');
  await input.press('Enter');
  await input.fill('Inbox');
  await rows.filter({ hasText: 'Save Inbox' }).waitFor();
  await visibility(page, true);
  assert.equal(await rows.count(), 0);
  await page.evaluate(async () => {
    await chrome.storage.local.set({ 'workspace.v1': { version: 1, spaces: [{ id: 'space', name: 'School', pinned: [
      { kind: 'folder', name: 'New Projects', id: 'projects', children: [{ kind: 'entry', id: 'inbox', title: 'New Inbox', url: 'https://fresh.test/' }] },
    ] }] } });
    const get = chrome.storage.local.get;
    fx.failWorkspace = true;
    chrome.storage.local.get = async keys => {
      if (fx.failWorkspace && keys.includes('workspace.v1')) {
        fx.failedWorkspace = true;
        throw new Error('Workspace unavailable');
      }
      return get(keys);
    };
  });
  await visibility(page, false);
  await page.waitForFunction(() => fx.failedWorkspace);
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions), []);
  await page.evaluate(async () => {
    fx.failWorkspace = false;
    const key = 'workspace.v1';
    await chrome.storage.local.set(await chrome.storage.local.get([key]));
  });
  await rows.filter({ hasText: 'New Inbox' }).waitFor();
  assert.equal(await input.inputValue(), 'Inbox');
  assert.match(await page.locator('#command-guide').textContent(), /New Projects/);
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions), [['tab', 7, { url: 'https://fresh.test/' }]]);
}));

test('Tab accepts path segments, Esc and Backspace cancel, Space enters keywords and blank Enter returns to the recent tab', { skip }, () => open(async (page, input, rows) => {
  // Path completion: Tab takes the shown segment and offers the next one.
  await input.fill('docs.test/');
  await input.pressSequentially('p');
  assert.equal(await input.inputValue(), 'docs.test/path/');
  await input.press('Tab');
  assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'search');
  await page.waitForFunction(() => document.querySelector('#composer-input').value === 'docs.test/path/notes');
  assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [15, 20]);
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  // Esc drops the offered ending and keeps the accepted segment.
  await input.press('Escape');
  assert.equal(await input.inputValue(), 'docs.test/path/');
  assert.equal(await rows.count(), 0);
  // Without a completion, Tab keeps its Ask role.
  await input.fill('docs.test/path/notes');
  await input.press('Tab');
  assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'ask');
  await input.press('Escape');
  assert.equal(await page.locator('#composer-form').getAttribute('data-mode'), 'search');

  // Folder navigation: Backspace on an empty query goes back, text is deleted first.
  await input.fill('> projects');
  await input.press('Enter');
  await page.locator('#command-guide').filter({ hasText: 'Projects' }).waitFor();
  await input.fill('x');
  await input.press('Backspace');
  await page.locator('#command-guide').filter({ hasText: 'Projects' }).waitFor();
  await input.press('Backspace');
  await page.locator('#command-guide').filter({ hasNotText: 'Projects' }).waitFor();
  assert.equal(await input.evaluate(el => el === document.activeElement), true);

  // Space enters keyword mode, and Esc aborts a pending suggestion request.
  await page.evaluate(() => {
    fx.pending = [];
    window.fetch = (url, options) => new Promise(() => fx.pending.push({ url, options }));
  });
  await page.locator('#command-options').click();
  await page.locator('#command-remote').check();
  await page.locator('#command-done').click();
  await input.fill('');
  await input.pressSequentially('!w ');
  assert.equal(await input.getAttribute('data-keyword'), 'w');
  await input.pressSequentially('rain');
  await page.waitForFunction(() => fx.pending.length === 1);
  await input.press('Escape');
  assert.equal(await page.evaluate(() => fx.pending[0].options.signal.aborted), true);
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.getAttribute('data-keyword'), null);

  // Enter on a blank command bar returns to the most recent tab.
  await rows.first().waitFor();
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions), [['tab', 4, { active: true }]]);
}));
