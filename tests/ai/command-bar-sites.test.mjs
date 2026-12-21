import test from 'node:test';
import assert from 'node:assert/strict';
import { customRows, siteKey, siteQuery, suggestionEndpoint, suggestionTitles, validSite } from '../../features/ai/extension/command-bar-model.js';

test('saved rows need a keyword or a name, and suggestions need a keyword and a search template', () => {
  const template = 'https://docs.test/s?q={q}';
  assert.equal(validSite({ name: 'Team docs', template }), true);
  assert.equal(validSite({ name: 'Status', template: 'https://status.test/' }), true);
  assert.equal(validSite({ template }), false);
  assert.equal(validSite({ name: '   ', template }), false);
  assert.equal(validSite({ name: 'x'.repeat(49), template }), false);
  assert.equal(validSite({ keyword: 'Docs', template }), false);
  assert.equal(validSite({ keyword: 'docs', template, endpoint: 'https://search.brave.com/api/suggest?q={q}' }), true);
  assert.equal(validSite({ keyword: 'docs', template, wikipedia: true }), true);
  // Remote suggestions never run without a keyword, never for fixed rows and use one source.
  assert.equal(validSite({ name: 'Docs', template, endpoint: 'https://search.brave.com/api/suggest?q={q}' }), false);
  assert.equal(validSite({ keyword: 'home', template: 'https://home.test/', wikipedia: true }), false);
  assert.equal(validSite({ keyword: 'docs', template, wikipedia: true, endpoint: 'https://search.brave.com/api/suggest?q={q}' }), false);
  assert.equal(validSite({ keyword: 'docs', template, wikipedia: 'yes' }), false);
  for (const endpoint of ['http://suggest.test/?q={q}', 'https://{q}.test/', 'https://suggest.test/', 'javascript:{q}', 'https://a:b@suggest.test/?q={q}']) {
    assert.equal(suggestionEndpoint(endpoint), null, endpoint);
    assert.equal(validSite({ keyword: 'docs', template, endpoint }), false, endpoint);
  }
  assert.equal(suggestionEndpoint('https://search.brave.com/api/suggest?q={q}'), 'https://search.brave.com');
  assert.equal(siteKey({ keyword: 'docs', name: 'Docs' }), 'docs');
  assert.equal(siteKey({ name: ' Team Docs ' }), '#team docs');
});

test('named rows match by name, templates fill typed text and keyword rows keep keyword lookup', () => {
  const sites = [
    { name: 'Status page', template: 'https://status.test/' },
    { keyword: 'cal', name: 'Calendar', template: 'https://cal.test/' },
    { name: 'Ticket', template: 'https://tracker.test/browse/{q}' },
    { keyword: 'docs', name: 'Team docs', template: 'https://docs.test/?q={q}' },
  ];
  assert.deepEqual(customRows('  ', sites), { fixed: [], templates: [] });
  assert.deepEqual(customRows('status', sites).fixed.map(row => row.url), ['https://status.test/']);
  assert.deepEqual(customRows('calendar', sites).fixed.map(row => row.url), ['https://cal.test/']);
  assert.deepEqual(customRows('cal.test', sites).fixed.map(row => row.url), ['https://cal.test/']);
  // Only named templates without a keyword appear for ordinary typing.
  assert.deepEqual(customRows('AB-12 #x', sites).templates.map(row => row.url), ['https://tracker.test/browse/AB-12%20%23x']);
  assert.equal(siteQuery('Ticket AB-12', sites), null);
  assert.equal(siteQuery('docs x', sites).url, 'https://docs.test/?q=x');
});

test('suggestion replies supply at most four plain titles and no addresses', () => {
  assert.deepEqual(suggestionTitles(['q', ['one', 2, '', ' ', 'two', 'x'.repeat(201), 'three', 'four', 'five'], [], ['javascript:1']]),
    ['one', 'two', 'three', 'four']);
  for (const data of [null, {}, ['q'], ['q', 'one'], false]) assert.deepEqual(suggestionTitles(data), []);
});
