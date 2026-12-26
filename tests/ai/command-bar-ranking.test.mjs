import test from 'node:test';
import assert from 'node:assert/strict';
import { siteQuery, pathCompletion, validSite, matching, emailDomain, tabIndex } from '../../features/ai/extension/command-bar-model.js';

test('site keywords, fixed targets and both bang positions preserve data and fragments', () => {
  const sites = [{ keyword: 'doc', template: 'https://example.org/s?q={q}#part' }, { keyword: 'home', template: 'https://example.org/' }];
  assert.equal(siteQuery('doc', sites), null);
  for (const text of ['doc a & #b', '!doc a & #b', 'a & #b !doc']) {
    assert.equal(siteQuery(text, sites).url, 'https://example.org/s?q=a%20%26%20%23b#part');
  }
  assert.equal(siteQuery('home', sites).url, 'https://example.org/');
  assert.equal(siteQuery('!doc', sites).url, 'https://example.org/');
  assert.equal(siteQuery('!g', sites).url, 'https://www.google.com/');
  assert.match(siteQuery('maps Sydney', sites).url, /maps.*query=Sydney/);
  assert.equal(siteQuery('!unknown', sites), null);
  for (const template of ['javascript:1', 'https://a:b@site.test/', 'https://{q}.test/', 'http://site.test']) {
    assert.equal(validSite({ keyword: 'bad', template }), false);
  }
});

test('completion offers one path segment and never adds a query or fragment', () => {
  const urls = ['https://docs.test/path/notes?q=test#anchor'];
  assert.equal(pathCompletion('docs.test/p', urls).suffix, 'ath/');
  assert.equal(pathCompletion('https://docs.test/path/', urls).suffix, 'notes');
  assert.equal(pathCompletion('docs.test/path/notes#', urls), null);
  assert.equal(pathCompletion('docs.test/path/nX', urls), null);
  assert.equal(pathCompletion('local.test/s', ['http://local.test/source/']).url, 'http://local.test/source/');
  assert.equal(emailDomain('person@Example.org'), 'https://example.org/');
  assert.equal(emailDomain('https://person@example.org'), undefined);
});

test('renamed tabs include the original title, exact names rank first and private tabs stay out', () => {
  const store = { favorites: [{ id: 'pin', customTitle: 'Notes', url: 'https://notes.test/' }], spaces: [] };
  const tabs = tabIndex([{ id: 1 }, { id: 2, incognito: true }, { id: 3, title: 'Work', lastAccessed: 10 },
    { id: 4, title: 'Notes inbox', lastAccessed: 11 }], 1, { store, members: { tabs: { 3: { e: 'pin' } } } });
  assert.deepEqual(tabs.map(tab => tab.label), ['Notes inbox', 'Notes']);
  const rows = tabs.map(tab => ({ contents: tab.label, aliases: tab.title }));
  assert.equal(matching(rows, 'notes')[0].contents, 'Notes');
  assert.equal(matching(rows, 'work')[0].contents, 'Notes');
});

test('private contexts never read synced keywords or register command listeners', async () => {
  const { installCommandBar } = await import('../../features/ai/extension/command-bar.js');
  const storage = { local: { get: assert.fail }, sync: { get: assert.fail } };
  const api = { storage, extension: { inIncognitoContext: true } };
  const root = { getElementById: () => ({ showModal: assert.fail }) };
  assert.equal(installCommandBar({ root, api, listen: assert.fail, subscribe: assert.fail }), null);
});

test('bounded results promote later exact matches and keep ties in source order', () => {
  const rows = [
    { contents: 'Elsewhere', aliases: 'Notes' }, { contents: 'My notes' },
    ...Array.from({ length: 150 }, (_, i) => ({ contents: 'Notes ' + i })),
    { contents: 'Notes' }, { contents: 'NOTES' },
  ];
  const ranked = matching(rows, 'notes');
  assert.deepEqual(ranked, [...rows.slice(-2), ...rows.slice(2, -2), rows[1], rows[0]]);
  for (const limit of [1, 3, 4, 100]) {
    assert.deepEqual(matching(rows, 'notes', limit), ranked.slice(0, limit));
    assert.deepEqual(matching(rows, '', limit), rows.slice(0, limit));
  }
});
