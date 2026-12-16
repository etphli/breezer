import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

async function open(t) {
  const page = await (await suite.browser()).newPage({ viewport: { width: 390, height: 844 } });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(3500);
  const fixture = seed();
  fixture.local['workspace.v1'].spaces[0].pinned[0].children.push({ kind: 'entry', id: 'secret', title: 'Private', url: 'file:///private' });
  await page.addInitScript(installFixture, { seed: fixture, bridge: true });
  await page.addInitScript(() => {
    window.saves = [];
    window.showSaveFilePicker = async () => {
      if (window.cancelSave) throw new DOMException('cancel', 'AbortError');
      return { createWritable: async () => ({
        async write(blob) { this.text = await blob.text(); },
        async close() { window.saves.push(this.text); },
      }) };
    };
  });
  const base = await suite.base();
  page.on('request', request => { if (!request.url().startsWith(base)) errors.push(request.url()); });
  await page.goto(base + '/shared-folder.html');
  await page.locator('#file:enabled').waitFor();
  const choose = async text => {
    await page.locator('#file').setInputFiles({ name: 'folder.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.locator('#file:enabled').waitFor();
  };
  const state = () => page.evaluate(() => fx.local['workspace.v1']);
  return { page, choose, state, add: page.locator('#add') };
}

test('save requires selection and confirmation, exports only reviewed pins and imports once', { skip }, async t => {
  const { page, choose, state, add } = await open(t);
  const before = await state();
  const save = page.locator('#outgoing button');
  assert.ok(await save.isDisabled());
  await page.selectOption('#folder', 'f-design');
  assert.equal(await page.locator('#export-list li').count(), 2);
  await page.evaluate(() => { window.cancelSave = true; });
  await save.click();
  await page.getByText('Save cancelled.').waitFor();
  assert.deepEqual(await page.evaluate(() => saves), []);
  await page.evaluate(() => { window.cancelSave = false; });
  await save.click();
  await page.getByText(/Copy saved/).waitFor();
  const [text] = await page.evaluate(() => saves);
  assert.doesNotMatch(text, /private|linear|calendar|f-design|e-figma|Work/i);
  await choose(text);
  assert.ok(await add.isDisabled());
  await page.selectOption('#space', 'space-personal');
  assert.deepEqual(await state(), before);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await captureScreenshot(page, { path: evidenceDir() + '/shared-folder.png', fullPage: true });
  await add.click();
  await page.getByText('Added 2 pins.').waitFor();
  const after = await state();
  assert.equal(after.spaces[1].pinned[0].children.length, 2);
  await choose(text);
  assert.ok(await add.isDisabled());
  assert.deepEqual(await state(), after);
});

test('inert file review resets on bad input and rechecks concurrent edits before writing', { skip }, async t => {
  const { page, choose, state, add } = await open(t);
  const before = await state();
  const text = JSON.stringify({ format: 'breezer.pinned-folder', version: 1, name: 'Design review', pins: [
    { title: '<img src="https://never.example/x">', url: 'https://safe.example/' },
    { title: 'Bad', url: 'javascript:alert(1)' },
  ] });
  await choose(text);
  assert.equal(await page.locator('#import-list li').count(), 1);
  assert.equal(await page.locator('img').count(), 0);
  await choose('null');
  assert.ok(await add.isHidden());
  assert.deepEqual(await state(), before);
  await choose(text);
  await page.evaluate(() => {
    const store = fx.local['workspace.v1'];
    store.rev++;
    store.spaces[0].pinned[0].children[0].customTitle = 'My edit';
  });
  await add.click();
  await page.getByText(/spaces changed/).waitFor();
  assert.equal((await state()).spaces[0].pinned[0].children.length, 3);
  await add.click();
  await page.getByText('Added 1 pin.').waitFor();
  const pins = (await state()).spaces[0].pinned[0].children;
  assert.equal(pins[0].customTitle, 'My edit');
  assert.equal(pins.at(-1).url, 'https://safe.example/');
});

test('ambiguous folder names require a specific destination', { skip }, async t => {
  const { page, choose, state, add } = await open(t);
  await page.evaluate(() => {
    const store = fx.local['workspace.v1'];
    store.rev++;
    store.spaces[0].pinned.push({ kind: 'folder', id: 'second', name: 'Design review', children: [] });
  });
  await choose(JSON.stringify({ format: 'breezer.pinned-folder', version: 1, name: 'Design review',
    pins: [{ title: 'New', url: 'https://safe.example/' }] }));
  await add.click();
  await page.getByText(/spaces changed/).waitFor();
  assert.ok(await add.isDisabled());
  assert.deepEqual(await page.locator('#target option').allTextContents(),
    ['Choose a folder…', 'Design review (folder 1)', 'Design review (folder 2)']);
  await page.selectOption('#target', 'second');
  await add.click();
  await page.getByText('Added 1 pin.').waitFor();
  const pins = (await state()).spaces[0].pinned;
  assert.equal(pins[0].children.length, 3);
  assert.equal(pins.at(-1).children.length, 1);
});

const shared = {
  format: 'breezer.pinned-folder', version: 1, name: 'Design review',
  pins: [
    { title: 'Their spec', url: 'https://docs.breezer.dev/spec' },
    { title: 'Remote', url: 'https://remote.example/' },
  ],
};

async function simulatedFile(page) {
  await page.setViewportSize({ width: 1120, height: 900 });
  await page.evaluate(data => {
    window.disk = { data, time: 1, checks: 0, reads: 0, writes: 0, commits: 0, aborts: 0 };
    window.showOpenFilePicker = async () => {
      if (disk.cancel) throw new DOMException('cancel', 'AbortError');
      return [{
        name: 'Design.json',
        async getFile() {
          disk.checks++;
          const file = new File([JSON.stringify(disk.data)], this.name, { lastModified: disk.time });
          return { size: file.size, lastModified: file.lastModified,
            arrayBuffer() { disk.reads++; return file.arrayBuffer(); } };
        },
        async createWritable(options) {
          if (disk.cancel) throw new DOMException('cancel', 'AbortError');
          disk.mode = options.mode;
          return {
            async write(blob) {
              disk.writes++;
              this.data = JSON.parse(await blob.text());
              if (disk.race) disk.data.pins[1].title = 'Edited';
            },
            async abort() { disk.aborts++; },
            async close() { disk.commits++; disk.time++; disk.data = this.data; },
          };
        },
      }];
    };
  }, shared);
}

test('connection is temporary, checks only visible metadata and imports reviewed increments once', { skip }, async t => {
  const { page, state, add } = await open(t);
  await simulatedFile(page);
  const before = await state();
  await page.clock.install();
  await page.evaluate(() => { disk.cancel = true; });
  await page.click('#connect');
  await page.getByText('Connection cancelled.').waitFor();
  assert.deepEqual(await state(), before);
  await page.evaluate(() => { disk.cancel = false; });
  await page.click('#connect');
  await page.locator('#import-list li').waitFor();
  assert.equal(await page.locator('#publish-list li').count(), 1);
  assert.match(await page.locator('#publish-note').textContent(), /Different titles/);
  await page.clock.runFor(5100);
  assert.deepEqual(await page.evaluate(() => [disk.checks, disk.reads, disk.writes]), [2, 1, 0]);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    disk.data.pins.push({ title: 'Another', url: 'https://another.example/' });
    disk.time++;
  });
  await page.clock.runFor(10100);
  assert.equal(await page.evaluate(() => disk.checks), 2);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(5100);
  await page.getByText(/file changed/).waitFor();
  assert.ok(await add.isHidden());
  assert.deepEqual(await state(), before);
  await page.click('#refresh');
  await page.locator('#import-list li').nth(1).waitFor();
  await add.click();
  await page.getByText('Added 2 pins.').waitFor();
  const after = await state();
  assert.equal(after.spaces[0].pinned[0].children[1].title, 'Sidebar spec');
  assert.ok(await add.isDisabled());
  await page.click('#disconnect');
  const checks = await page.evaluate(() => disk.checks);
  await page.clock.runFor(11000);
  assert.equal(await page.evaluate(() => disk.checks), checks);
  await page.click('#connect');
  await page.getByText(/No new pins/).waitFor();
  assert.ok(await add.isDisabled());
  assert.deepEqual(await state(), after);
  assert.equal(await page.evaluate(() => disk.writes), 0);
  await page.reload();
  await page.locator('#connect:enabled').waitFor();
  assert.ok(await page.locator('#connected').isHidden());
  assert.ok(await add.isHidden());
});

test('same-size edits invalidate import and a concurrent change during export aborts the staged write', { skip }, async t => {
  const { page, state, add } = await open(t);
  await simulatedFile(page);
  const before = await state();
  await page.click('#connect');
  await page.evaluate(() => { disk.data.pins[1].title = 'Update'; });
  await add.click();
  await page.getByText(/file changed/).waitFor();
  assert.deepEqual(await state(), before);
  await page.click('#refresh');
  await page.evaluate(() => { disk.cancel = true; });
  await page.click('#append');
  await page.getByText('Save cancelled.').waitFor();
  assert.equal(await page.evaluate(() => disk.writes), 0);
  await page.evaluate(() => { disk.cancel = false; disk.race = true; });
  await page.click('#append');
  await page.getByText(/file changed/).waitFor();
  assert.deepEqual(await page.evaluate(() => [disk.mode, disk.aborts, disk.commits, disk.data.pins[1].title]),
    ['exclusive', 1, 0, 'Edited']);
  await page.evaluate(() => { disk.race = false; });
  await page.click('#refresh');
  await page.click('#append');
  await page.getByText('Added pins to the shared file.').waitFor();
  const disk = await page.evaluate(() => window.disk);
  assert.equal(disk.commits, 1);
  assert.deepEqual(disk.data.pins.map(pin => pin.title).slice(0, 2), ['Their spec', 'Edited']);
  assert.equal(disk.data.pins.length, 3);
  assert.doesNotMatch(JSON.stringify(disk.data), /private|secret|f-design/i);
  assert.ok(await page.isDisabled('#append'));
  assert.deepEqual(await state(), before);
});

test('connected files with skipped or unknown data stay read-only', { skip }, async t => {
  const { page } = await open(t);
  await simulatedFile(page);
  await page.evaluate(() => {
    disk.data.pins.push({ title: 'Hidden', url: 'https://private.example/?token=x' });
    disk.data.extra = 'preserve';
  });
  await page.click('#connect');
  await page.getByText(/extra or skipped/).waitFor();
  assert.ok(await page.isDisabled('#append'));
  assert.equal(await page.locator('#import-list li').count(), 1);
  assert.doesNotMatch(await page.locator('body').innerText(), /token=x/);
  assert.equal(await page.evaluate(() => disk.writes), 0);
});

test('real browser file stream preserves remote pins and excludes private local addresses', { skip }, async t => {
  const { page } = await open(t);
  await page.setViewportSize({ width: 1120, height: 900 });
  await page.evaluate(async data => {
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle('shared.json', { create: true });
    const stream = await handle.createWritable();
    await stream.write(JSON.stringify(data));
    await stream.close();
    window.showOpenFilePicker = async () => [handle];
    fx.local['workspace.v1'].spaces[0].pinned[0].children.push(
      { kind: 'entry', id: 'q', title: 'Private query', url: 'https://safe.example/?secret=1' },
      { kind: 'entry', id: 'u', title: 'Private login', url: 'https://a:b@host.example/' });
  }, shared);
  await page.click('#connect');
  await page.locator('#publish-list li').waitFor();
  await captureScreenshot(page, { path: evidenceDir() + '/shared-folder-connected.png', fullPage: true });
  await page.click('#append');
  await page.getByText('Added pins to the shared file.').waitFor();
  const result = await page.evaluate(async () => {
    const [handle] = await window.showOpenFilePicker();
    return JSON.parse(await (await handle.getFile()).text());
  });
  assert.deepEqual(result.pins.slice(0, 2), shared.pins);
  assert.equal(result.pins.length, 3);
  assert.equal(result.pins[2].url, 'https://www.figma.com/file/sidebar');
});
