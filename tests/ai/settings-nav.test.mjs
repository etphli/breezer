import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { categoryFromHash, groupResults, normalizeText, rankEntries } from '../../features/ai/extension/settings-nav.js';
import { parseRoute } from '../../features/ai/extension/workspace-store.js';

const html = readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8');

test('settings routes accept a category and keep the settings view', () => {
  assert.equal(categoryFromHash('#/settings/appearance'), 'appearance');
  assert.equal(categoryFromHash('#/settings'), null);
  assert.equal(categoryFromHash('#/sidebar?w=1'), null);
  assert.equal(categoryFromHash('#/settings/<script>'), null);
  assert.deepEqual(parseRoute('#/settings/languages'), { view: 'settings', windowId: null });
  assert.deepEqual(parseRoute('#/settingsx'), { view: 'sidebar', windowId: null });
});

test('every navigation category has a page, and Other leaves for native settings', () => {
  const links = [...html.matchAll(/class="nav-item" href="#\/settings\/([a-z-]+)" data-category="([a-z-]+)"/g)];
  assert.ok(links.length >= 10);
  for (const [, href, category] of links) {
    assert.equal(href, category);
    assert.match(html, new RegExp(`data-page="${category}"`), category);
  }
  assert.match(html, /id="open-native-settings" class="nav-item" type="button"[^>]*>.*<span>All browser settings<\/span>/);
  // Peer feature mounts keep their containers and categories.
  for (const [id, page] of [['password-settings', 'passwords'], ['sync-settings', 'sync'], ['translation-settings', 'languages']]) {
    assert.match(html, new RegExp(`data-page="${page}"[^>]*>\\s*<div id="${id}"`), id);
  }
});

test('search ranks titles above keywords and descriptions, and every word must match', () => {
  const entries = [
    { kind: 'setting', category: 'layout', categoryLabel: 'Layout', title: 'Sidebar width', description: 'Space for tab titles.', terms: 'size' },
    { kind: 'setting', category: 'appearance', categoryLabel: 'Appearance', title: 'Appearance', description: 'System follows your Mac.', terms: 'dark mode light mode' },
    { kind: 'native', category: 'browser', categoryLabel: 'Browser settings', title: 'Privacy and security', description: 'Cookies and Safe Browsing.', terms: 'clear browsing data' },
    { kind: 'setting', category: 'appearance', categoryLabel: 'Appearance', title: 'Sidebar font size', description: 'Changes tab titles.', terms: 'text' },
  ];
  assert.deepEqual(rankEntries(entries, 'sidebar').map((entry) => entry.title), ['Sidebar width', 'Sidebar font size']);
  assert.deepEqual(rankEntries(entries, 'Dark  MODE').map((entry) => entry.title), ['Appearance']);
  assert.deepEqual(rankEntries(entries, 'cookies').map((entry) => entry.title), ['Privacy and security']);
  assert.deepEqual(rankEntries(entries, 'sidebar cookies'), []);
  assert.deepEqual(rankEntries(entries, '   '), []);
  assert.equal(normalizeText('Breezer’s Café'), 'breezers cafe');
  const groups = groupResults(rankEntries(entries, 'size'));
  assert.deepEqual(groups.map((group) => group.label), ['Appearance', 'Layout']);
});

test('Enter during IME composition stays with the input method and does not open a result', async () => {
  const { createDom, event, userType } = await import('./settings-dom.mjs');
  const { mountSettingsNav } = await import(process.env.BREEZER_SETTINGS_NAV_MODULE || '../../features/ai/extension/settings-nav.js');
  const dom = createDom(html);
  Object.assign(globalThis, dom.globals);
  const loc = { hash: '#/settings' };
  mountSettingsNav({ api: {}, document: dom.document, location: loc });
  const search = dom.document.getElementById('settings-search');
  userType(search, 'privacy');
  const results = [...dom.document.getElementById('settings-results').querySelectorAll('[role="option"]')];
  assert.ok(results.length > 0, 'the query has results');
  let opened = 0;
  for (const option of results) option.click = () => { opened += 1; };
  for (const init of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }, { key: 'Escape', isComposing: true }, { key: 'ArrowDown', keyCode: 229 }]) {
    const keydown = event('keydown', init);
    search.dispatchEvent(keydown);
    assert.equal(keydown.defaultPrevented, false, JSON.stringify(init));
  }
  assert.equal(opened, 0);
  assert.equal(search.value, 'privacy');
  const enter = event('keydown', { key: 'Enter' });
  search.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.equal(opened, 1, 'a plain Enter still opens the active result');
});

test('reused search entries reflect changed title, keywords, category and description', () => {
  const entry = { title: 'Original', terms: 'before', categoryLabel: 'General', description: 'Old description' };
  assert.deepEqual(rankEntries([entry], 'original'), [entry]);
  entry.title = 'Renamed';
  entry.terms = 'after';
  entry.categoryLabel = 'Appearance';
  entry.description = 'Fresh description';
  assert.deepEqual(rankEntries([entry], 'original'), []);
  for (const query of ['renamed', 'after', 'appearance', 'fresh']) assert.deepEqual(rankEntries([entry], query), [entry]);
});
