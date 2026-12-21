import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, evidenceDir, captureScreenshot } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
const bookmarks = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="123" PERSONAL_TOOLBAR_FOLDER="true">Work &amp; travel</H3>
  <DL><p>
    <DT><A HREF="https://example.org" ICON="data:image/png;base64,AAAA">One</A>
    <DT><A HREF="https://EXAMPLE.org/">Repeat</A>
    <DT><H3 FOLDED>Research</H3>
    <DL><p>
      <DT><A HREF="https://example.org/a?x=1&amp;y=2">Two &amp; more</A>
      <DT><A HREF="https://example.org/#three">Three</A>
    </DL><p>
    <DT><A HREF="http://example.org/four">Four</A>
  </DL><p>
  <DT><H3 FOLDED>Reading List</H3><DL><p>
    <DT><A HREF="https://example.org/">Also here</A>
    <DT><A HREF="javascript:alert(1)">JS</A>
    <DT><A HREF="file:///a">Local</A>
    <DT><A HREF="https://user:pass@example.org/">Private</A>
    <DT><A HREF="/relative">Relative</A>
  </DL><p>
  <DT><A HREF="https://example.org/end">&lt;img src=x&gt;</A>
</DL><p>
<img src="https://never.example/icon"><iframe src="https://never.example/"></iframe>`;

const leaf = name => `<dict><key>WebBookmarkType</key><string>WebBookmarkTypeLeaf</string>
<key>URIDictionary</key><dict><key>title</key><string>${name}</string></dict>
<key>URLString</key><string>https://example.org/${name}</string></dict>`;
const safari = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Children</key><array>
<dict><key>Title</key><string>Favorites</string><key>Children</key><array>${leaf('First')}</array></dict>
<dict><key>Title</key><string>com.apple.ReadingList</string>
<key>WebBookmarkType</key><string>WebBookmarkTypeList</string>
<key>Children</key><array>${leaf('Second')}${leaf('Third')}${leaf('Third')}</array></dict>
</array></dict></plist>`;

async function open(t) {
  const page = await (await suite.browser()).newPage({ viewport: { width: 390, height: 844 } });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(3500);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  const base = await suite.base();
  page.on('request', request => { if (!request.url().startsWith(base)) errors.push(request.url()); });
  await page.goto(base + '/browser-import.html');
  const choose = async (name, text) => {
    await page.locator('input:enabled').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
    await page.locator('input:enabled').waitFor();
  };
  const state = () => page.evaluate(() => fx.local['workspace.v1']);
  return { page, choose, state, button: page.locator('button'), status: page.getByRole('status') };
}

test('preview is inert, ordered, scoped to a space and repeat-safe', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  await choose('bookmarks.html', bookmarks);
  await page.locator('select').selectOption('space-personal');
  assert.deepEqual(await state(), before);
  assert.match(await status.innerText(), /1 duplicate.*4 unsupported/);
  assert.equal(await page.locator('img, iframe').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await captureScreenshot(page, { path: evidenceDir() + '/browser-import.png' });
  await button.click();
  await page.getByText(/Imported 6/).waitFor();
  const after = await state();
  assert.deepEqual(after.spaces[0], before.spaces[0]);
  assert.deepEqual(after.spaces[1].pinned.map(f => [f.name, ...f.children.map(c => c.title)]), [
    ['Work & travel', 'One'], ['Work & travel › Research', 'Two & more', 'Three'],
    ['Work & travel', 'Four'], ['Reading List', 'Also here'], ['Bookmarks', '<img src=x>'],
  ]);
  assert.equal(after.spaces[1].pinned[1].children[0].url, 'https://example.org/a?x=1&y=2');
  await choose('again.htm', bookmarks);
  assert.match(await status.innerText(), /No new links/);
  assert.ok(await button.isDisabled());
  assert.deepEqual(await state(), after);
});

test('Safari XML preserves list order and refreshes stale previews before saving', { skip }, async t => {
  const { page, choose, state, button } = await open(t);
  await choose('Bookmarks.plist', safari);
  assert.deepEqual(await page.locator('summary').allTextContents(), ['Favorites (1)', 'Reading List (2)']);
  await page.evaluate(() => { fx.local['workspace.v1'].rev++; });
  await button.click();
  await page.getByText(/spaces changed/).waitFor();
  assert.equal((await state()).spaces[0].pinned.length, 2);
  await button.click();
  await page.getByText(/Imported 3/).waitFor();
  assert.deepEqual((await state()).spaces[0].pinned.at(-1).children.map(c => c.title), ['Second', 'Third']);
  await choose('copy.xml', safari);
  assert.ok(await button.isDisabled());
});

const folder = (name, children) => ({ type: 'folder', name, children });
const link = (name, url) => ({ type: 'url', name, url });
const chromiumFile = (...children) => JSON.stringify({
  version: 1,
  roots: {
    bookmark_bar: folder('Bookmarks bar', children),
    other: folder('Other bookmarks', [link('Also here', 'https://example.org/')]),
    synced: folder('Mobile bookmarks', []),
  },
});

test('copied Chromium Bookmarks and JSON exports share review, ordering and repeat detection', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  const source = chromiumFile(
    link('First', 'https://EXAMPLE.org'), link('Duplicate', 'https://example.org/'),
    folder('Research', [link('<img src=x>', 'https://example.org/a'), link('', 'https://example.org/b')]),
    link('Last', 'https://example.org/end'), link('Internal', 'chrome://settings'),
    link('Script', 'javascript:alert(1)'), link('Private', 'https://user:pass@example.org/'),
  );
  await choose('Bookmarks', source);
  assert.match(await status.innerText(), /5 new links.*1 duplicate.*3 unsupported/);
  assert.equal(await page.locator('img').count(), 0);
  assert.deepEqual(await state(), before);
  await button.click();
  await page.getByText(/Imported 5/).waitFor();
  const after = await state();
  const pins = after.spaces[0].pinned;
  assert.deepEqual(pins.slice(0, 2), before.spaces[0].pinned);
  assert.deepEqual(pins.slice(2).map(f => [f.name, ...f.children.map(c => c.title)]), [
    ['Bookmarks bar', 'First'], ['Bookmarks bar › Research', '<img src=x>', 'example.org'],
    ['Bookmarks bar', 'Last'], ['Other bookmarks', 'Also here'],
  ]);
  await choose('copied.json', source);
  assert.match(await status.innerText(), /No new links/);
  assert.ok(await button.isDisabled());
  assert.deepEqual(await state(), after);
});

test('Chromium root folders follow file order and metadata is ignored', { skip }, async t => {
  const { page, choose } = await open(t);
  const entry = link('Example', 'https://example.org/');
  await choose('export.JSON', JSON.stringify({ roots: {
    other: folder('Other', [entry]),
    sync_transaction_version: '1',
    custom: folder('Custom', [entry]),
    bookmark_bar: folder('Bar', [entry]),
    synced: folder('Mobile', [entry]),
  } }));
  assert.deepEqual(await page.locator('summary').allTextContents(), [
    'Other (1)', 'Custom (1)', 'Bar (1)', 'Mobile (1)',
  ]);
});

test('malformed Chromium trees and excessive depth or link counts invalidate the entire preview', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  const first = link('First', 'https://example.org/');
  let deep = first;
  for (let i = 0; i < 24; i++) deep = folder('', [deep]);
  await choose('Bookmarks.json', chromiumFile(first));
  assert.ok(await button.isEnabled());
  for (const text of [
    '{"roots":', '{"roots":[]}', JSON.stringify({ roots: { bookmark_bar: first } }),
    chromiumFile(first, null), chromiumFile(first, folder('Bad', {})),
    chromiumFile(first, link('Bad', 42)), chromiumFile(first, link({}, first.url)),
    chromiumFile(first, { type: 'unknown' }), chromiumFile(deep),
    chromiumFile(...Array(2000).fill(link('Unsupported', 'file:///a'))),
  ]) {
    await choose('Bookmarks', text);
    assert.ok(await button.isDisabled());
    assert.match(await status.innerText(), /Choose/);
    assert.equal(await page.locator('summary').count(), 0);
  }
  assert.deepEqual(await state(), before);
});

test('invalid or oversized files clear previous preview without saving', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  await choose('Bookmarks.plist', safari);
  assert.ok(await button.isEnabled());
  for (const [name, text] of [
    ['bad.plist', 'bplist00'], ['bad.xml', safari.slice(0, -10)],
    ['bad.xml', '<!DOCTYPE plist [<!ENTITY x "abc">]>' + safari],
    ['bad.html', '<a href="https://example.org">page</a>'],
    ['empty.html', '<dl><dt><a href="chrome://settings">settings</a></dl>'],
    ['deep.html', '<dl>'.repeat(26) + '<dt><a href="https://example.org/">deep</a>' + '</dl>'.repeat(26)],
    ['many.html', '<dl>' + '<dt><a href="https://example.org/">many</a>'.repeat(2001) + '</dl>'],
    ['big.html', 'x'.repeat(8388609)], ['bad.json', bookmarks],
  ]) {
    await choose(name, text);
    assert.ok(await button.isDisabled(), name);
    assert.ok(await status.innerText());
    assert.equal(await page.locator('summary').count(), 0);
  }
  assert.deepEqual(await state(), before);
});

// Generate real bplist00 object tables without opening any browser profile.
function binaryPlist(expression) {
  return execFileSync('python3', ['-c', `
import datetime, plistlib, sys
def leaf(title, url='https://example.org/'):
    return dict(WebBookmarkType='WebBookmarkTypeLeaf', URIDictionary=dict(title=title), URLString=url)
def folder(title, *items):
    return dict(Title=title, Children=list(items))
first = leaf('Café 🌊')
root = dict(Children=[
    folder('旅行', first, leaf('Repeat'), folder('Research', leaf('<img src=x>', 'https://example.org/a')),
           leaf('Last', 'https://example.org/end')),
    folder('com.apple.ReadingList', leaf('Again'), leaf('Local', 'file:///a'),
           leaf('Script', 'javascript:alert(1)'), leaf('Private', 'https://u:p@example.org/'))
], Metadata=[True, False, 1, 2.5, b'abc', datetime.datetime(2025, 1, 1), list(range(300))])
sys.stdout.buffer.write(plistlib.dumps(${expression}, fmt=plistlib.FMT_BINARY, sort_keys=False))
`]);
}

test('Safari binary bookmarks and Reading List share ordered review and repeat detection', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  const file = binaryPlist('root');
  await choose('Bookmarks.plist', file);
  assert.match(await status.innerText(), /4 new links.*1 duplicate.*3 unsupported/);
  assert.deepEqual(await state(), before);
  assert.equal(await page.locator('img').count(), 0);
  await button.click();
  await page.getByText(/Imported 4/).waitFor();
  const after = await state();
  assert.deepEqual(after.spaces[0].pinned.slice(2).map(f => [f.name, ...f.children.map(c => c.title)]), [
    ['旅行', 'Café 🌊'], ['旅行 › Research', '<img src=x>'], ['旅行', 'Last'], ['Reading List', 'Again'],
  ]);
  await choose('Copy.PLIST', file);
  assert.match(await status.innerText(), /No new links/);
  assert.ok(await button.isDisabled());
  assert.deepEqual(await state(), after);
});

test('malformed or excessive binary plists clear review without importing partial results', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  const source = binaryPlist('dict(Children=[first])');
  await choose('Bookmarks.plist', source);
  assert.ok(await button.isEnabled());
  // Small fixture starts with a one-key root dictionary using byte references.
  assert.equal(source[8], 0xd1);
  assert.equal(source.at(-25), 1);
  const table = Number(source.readBigUInt64BE(source.length - 8));
  assert.equal(source.at(-26), 1);
  const duplicateKey = binaryPlist('dict(Children=[first], Metadata=True)');
  assert.equal(duplicateKey[8], 0xd2);
  duplicateKey[10] = duplicateKey[9];
  const change = (offset, value) => {
    const copy = Buffer.from(source);
    copy[offset < 0 ? copy.length + offset : offset] = value;
    return copy;
  };
  for (const bad of [
    change(7, 49), change(-26, 0), change(-25, 3), change(-24, 255), change(-9, 255),
    change(-1, 8), change(table, 9), change(table + 1, 8), change(table + 1, 10), duplicateKey,
    change(8, 0xdf), change(9, 255), change(10, 0), change(10, 255),
    change(source.indexOf(Buffer.from('🌊', 'utf16le').swap16()) + 2, 0),
    binaryPlist('dict(Children=[first, first])'),
    binaryPlist('dict(Children=[first, dict(URLString=1)])'),
    binaryPlist('dict(Children=[first, dict(Children=True)])'),
    binaryPlist('dict(Children=[first], Metadata=' + '['.repeat(65) + '0' + ']'.repeat(65) + ')'),
    binaryPlist('dict(Children=[first], Metadata=["x"*65536]*150)'),
    binaryPlist('dict(Children=[first], Metadata=[0]*200001)'),
    binaryPlist('dict(Children=[leaf("x") for _ in range(2001)])'),
    binaryPlist('folder("A",'.repeat(25) + 'first' + ')'.repeat(25)),
  ]) {
    await choose('Broken.plist', bad);
    assert.ok(await button.isDisabled());
    assert.match(await status.innerText(), /Choose/);
    assert.equal(await page.locator('summary').count(), 0);
  }
  assert.deepEqual(await state(), before);
});

// Firefox and Zen Places backups, as written by Bookmarks › Backup and bookmarkbackups/.
const place = (title, uri, index) => ({ type: 'text/x-moz-place', title, uri, ...(index === undefined ? {} : { index }) });
const box = (guid, title, children, extra = {}) => ({ guid, title, type: 'text/x-moz-place-container', children, ...extra });
const firefoxFile = (...toolbar) => JSON.stringify(box('root________', '', [
  box('menu________', 'menu', [
    place('Most Visited', 'place:sort=8&maxResults=10', 0),
    { type: 'text/x-moz-place-separator', index: 1 },
    box('a', 'Recipes', [place('Bread', 'https://example.org/bread')], { index: 2 }),
  ], { index: 0, root: 'bookmarksMenuFolder' }),
  box('toolbar_____', 'toolbar', toolbar, { index: 1, root: 'toolbarFolder' }),
  box('tags________', 'tags', [box('t', 'tagged', [place('Tag copy', 'https://example.org/tagged')])], { index: 2, root: 'tagsFolder' }),
  box('unfiled_____', 'unfiled', [place(null, 'https://EXAMPLE.org')], { index: 3, root: 'unfiledBookmarksFolder' }),
  box('mobile______', 'mobile', [], { index: 4, root: 'mobileFolder' }),
], { root: 'placesRoot' }));

// Minimal greedy LZ4 block encoder so the fixture carries real back-references.
function mozLz4(text) {
  const src = Buffer.from(text);
  const out = [];
  const lengthBytes = n => { for (; n >= 255; n -= 255) out.push(255); out.push(n); };
  const emit = (from, to, offset, match) => {
    const literals = to - from;
    out.push(Math.min(literals, 15) << 4 | (offset ? Math.min(match - 4, 15) : 0));
    if (literals >= 15) lengthBytes(literals - 15);
    out.push(...src.subarray(from, to));
    if (!offset) return;
    out.push(offset & 255, offset >> 8);
    if (match - 4 >= 15) lengthBytes(match - 19);
  };
  const seen = new Map();
  let anchor = 0;
  let matches = 0;
  for (let i = 0; i + 12 < src.length;) {
    const key = src.readUInt32LE(i);
    const candidate = seen.get(key);
    seen.set(key, i);
    if (candidate === undefined || i - candidate > 65535) { i++; continue; }
    let match = 4;
    while (i + match < src.length - 5 && src[candidate + match] === src[i + match]) match++;
    emit(anchor, i, i - candidate, match);
    matches++;
    i += match;
    anchor = i;
  }
  emit(anchor, src.length);
  assert.ok(matches > 3);
  const header = Buffer.alloc(12);
  header.write('mozLz40\0', 'latin1');
  header.writeUInt32LE(src.length, 8);
  return Buffer.concat([header, Buffer.from(out)]);
}

test('Firefox and Zen JSON backups keep index order, nested folders and repeat safety', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  // Children listed out of order must follow their Places index.
  const source = firefoxFile(
    place('Last', 'https://example.org/end', 3),
    place('First', 'https://example.org/first', 0),
    box('r', 'Research', [
      place('<img src=x>', 'https://example.org/a', 1), place('', 'https://example.org/b', 0),
    ], { index: 1 }),
    place('Script', 'javascript:alert(1)', 2),
  );
  await choose('bookmarks-2026-12-01.json', source);
  assert.deepEqual(await page.locator('summary').allTextContents(), [
    'Bookmarks Menu › Recipes (1)', 'Bookmarks Toolbar (1)', 'Bookmarks Toolbar › Research (2)',
    'Bookmarks Toolbar (1)', 'Other Bookmarks (1)',
  ]);
  assert.match(await status.innerText(), /6 new links.*0 duplicates.*2 unsupported/);
  assert.equal(await page.locator('img').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await state(), before);
  await captureScreenshot(page, { path: evidenceDir() + '/browser-import-firefox-backup.png', fullPage: true });
  await button.click();
  await page.getByText(/Imported 6/).waitFor();
  const after = await state();
  assert.deepEqual(after.spaces[0].pinned.slice(0, 2), before.spaces[0].pinned);
  assert.deepEqual(after.spaces[0].pinned.slice(2).map(f => [f.name, ...f.children.map(c => c.title)]), [
    ['Bookmarks Menu › Recipes', 'Bread'], ['Bookmarks Toolbar', 'First'],
    ['Bookmarks Toolbar › Research', 'example.org', '<img src=x>'], ['Bookmarks Toolbar', 'Last'],
    ['Other Bookmarks', 'example.org'],
  ]);
  // The compressed automatic backup of the same tree is a no-op repeat.
  await choose('bookmarks-2026-12-01_7_abc.jsonlz4', mozLz4(source));
  assert.match(await status.innerText(), /No new links/);
  assert.ok(await button.isDisabled());
  assert.deepEqual(await state(), after);
});

test('Firefox jsonlz4 backups import, and malformed backups invalidate the whole preview', { skip }, async t => {
  const { page, choose, state, button, status } = await open(t);
  const before = await state();
  const first = place('First', 'https://example.org/', 0);
  const good = firefoxFile(first, place('Second', 'https://example.org/second', 1));
  await choose('Backup.JSONLZ4', mozLz4(good));
  assert.deepEqual(await page.locator('summary').allTextContents(), [
    'Bookmarks Menu › Recipes (1)', 'Bookmarks Toolbar (2)', 'Other Bookmarks (1)',
  ]);
  assert.ok(await button.isEnabled());
  let deep = first;
  for (let i = 0; i < 24; i++) deep = box('d', 'D', [deep]);
  const compressed = mozLz4(good);
  const tweak = (offset, value) => { const copy = Buffer.from(compressed); copy[offset] = value; return copy; };
  for (const [name, bad] of [
    ['b.json', firefoxFile(first, { type: 'text/x-moz-place-separator', children: [first] })],
    ['b.json', firefoxFile(first, null)], ['b.json', firefoxFile(first, { type: 'text/x-moz-place', title: 'x', uri: 4 })],
    ['b.json', firefoxFile(first, { type: 'text/x-moz-unknown' })], ['b.json', firefoxFile(first, { ...first, index: 'a' })],
    ['b.json', firefoxFile(first, { ...first, title: {} })], ['b.json', firefoxFile(box('x', 'X', {}))],
    ['b.json', firefoxFile(deep)], ['b.json', firefoxFile(...Array(2001).fill(first))],
    ['b.jsonlz4', Buffer.from(good)], ['b.jsonlz4', compressed.subarray(0, 11)],
    ['b.jsonlz4', compressed.subarray(0, -3)], ['b.jsonlz4', tweak(8, compressed[8] + 1)],
    ['b.jsonlz4', tweak(11, 255)], ['b.jsonlz4', Buffer.concat([compressed, Buffer.from([0x0f, 0, 0])])],
  ]) {
    await choose(name, bad);
    assert.ok(await button.isDisabled(), name);
    assert.match(await status.innerText(), /Choose/, name);
    assert.equal(await page.locator('summary').count(), 0);
  }
  assert.deepEqual(await state(), before);
});
