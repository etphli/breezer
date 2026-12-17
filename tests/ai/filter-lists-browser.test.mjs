import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';

const suite = browserSuite();

async function editor() {
  const page = await (await suite.browser()).newPage();
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    window.chrome ??= {};
    window.fx = { requests: [], allow: false, fail: false };
    const read = () => JSON.parse(localStorage.rules || '[{"id":19}]');
    chrome.storage = { local: {
      get: async () => JSON.parse(localStorage.filters || '{}'),
      set: async value => { localStorage.filters = JSON.stringify(value); },
    } };
    chrome.permissions = {
      request: async request => {
        fx.requests.push(request);
        if (fx.allow) localStorage.granted = 'yes';
        return fx.allow;
      },
      contains: async () => Boolean(localStorage.granted),
    };
    chrome.declarativeNetRequest = {
      getDynamicRules: async () => read(),
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        if (fx.fail) throw Error('Rule quota exceeded');
        localStorage.rules = JSON.stringify([...read().filter(rule => !removeRuleIds.includes(rule.id)), ...addRules]);
      },
    };
  });
  await page.goto(await suite.base() + '/filter-lists.html');
  const rules = () => page.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  const upload = text => page.setInputFiles('#file', { name: 'ads.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  const message = text => page.locator('#status').filter({ hasText: text }).waitFor();
  return { page, rules, upload, message, errors };
}

test('review local files, deny, apply, edit, disable and restore without touching other rules', { skip }, async () => {
  const { page, rules, upload, message, errors } = await editor();
  await page.fill('#sites', 'news.example');
  await page.fill('#blocked', 'ads.example');
  await upload('tracker.example\n@@||allow.example^');
  await message('line 2');
  assert.equal(await page.inputValue('#blocked'), 'ads.example');
  await upload('||tracker.example^\nADS.example');
  await message('Added');
  assert.equal(await page.textContent('#count'), '2 unique domains');
  assert.deepEqual(await page.evaluate(() => fx.requests), []);
  await page.click('#apply');
  await message('declined');
  assert.deepEqual(await rules(), [{ id: 19 }]);
  await page.evaluate(() => { fx.allow = true; });
  await page.click('#apply');
  await message('saved');
  const initial = await rules();
  assert.deepEqual(initial[1].condition, {
    requestDomains: ['ads.example', 'tracker.example'], initiatorDomains: ['news.example'], excludedResourceTypes: ['main_frame'],
  });
  assert.equal(initial[1].action.type, 'block');
  await captureScreenshot(page, { path: evidenceDir() + '/filter-lists.png', fullPage: true });
  await page.fill('#blocked', 'other.example');
  await page.evaluate(() => { fx.fail = true; });
  await page.click('#apply');
  await message('quota');
  assert.deepEqual(await rules(), initial);
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.inputValue('#blocked'), 'ads.example\ntracker.example');
  await page.evaluate(() => { fx.allow = true; });
  await page.fill('#blocked', 'other.example');
  await page.click('#apply');
  await message('saved');
  assert.equal((await rules()).length, 2);
  await page.fill('#blocked', 'unfinished');
  await page.click('#disable');
  await message('disabled');
  assert.deepEqual(await rules(), [{ id: 19 }]);
  await page.click('#restore');
  assert.equal(await page.inputValue('#blocked'), 'other.example');
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.textContent('#state'), 'Off');
  assert.equal(await page.inputValue('#blocked'), 'other.example');
  assert.deepEqual(await page.evaluate(() => fx.requests), []);
  await page.setViewportSize({ width: 320, height: 720 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(errors, []);
});

test('a linked file is read manually and reviewed before changing the draft or rules', { skip }, async () => {
  const { page, rules, message, errors } = await editor();
  await page.fill('#sites', 'news.example');
  await page.fill('#blocked', 'old.example');
  await page.evaluate(() => { fx.allow = true; });
  await page.click('#apply');
  await message('saved');
  const initial = await rules();

  // Use a real structured-cloneable handle from Chromium's private fixture filesystem.
  await page.addInitScript(() => {
    const handle = async () => (await navigator.storage.getDirectory()).getFileHandle('local.txt', { create: true });
    window.writeList = async text => {
      const stream = await (await handle()).createWritable();
      await stream.write(text);
      await stream.close();
    };
    window.showOpenFilePicker = async () => [await handle()];
    const getFile = FileSystemFileHandle.prototype.getFile;
    window.reads = 0;
    FileSystemFileHandle.prototype.getFile = function () {
      window.reads++;
      return getFile.call(this);
    };
  });
  await page.reload();
  const write = text => page.evaluate(value => writeList(value), text);
  await write('||new.example^\nNEW.example');
  await page.click('#subscribe');
  await page.waitForSelector('#review');
  assert.equal(await page.textContent('#diff'), '+ new.example\n− old.example');
  assert.equal(await page.inputValue('#blocked'), 'old.example');
  await page.click('#dismiss');
  await page.reload();
  await page.waitForSelector('#refresh');
  assert.equal(await page.textContent('#source'), 'local.txt');
  assert.equal(await page.evaluate(() => reads), 0);
  for (const [text, error] of [
    ['# empty', 'No domains'], ['invalid', 'line 1'], ['é'.repeat(131073), '256 KiB'],
    [Array.from({ length: 1001 }, (_, i) => i + '.example').join('\n'), '1,000'],
  ]) {
    await write(text);
    await page.click('#refresh');
    await message(error);
    assert.equal(await page.inputValue('#blocked'), 'old.example');
    assert.equal(await page.isVisible('#review'), false);
  }
  await write('0.0.0.0 refreshed.example');
  await page.click('#refresh');
  await page.click('#replace');
  assert.equal(await page.inputValue('#blocked'), 'refreshed.example');
  assert.equal(await page.inputValue('#sites'), 'news.example');
  assert.deepEqual(await page.evaluate(() => fx.requests), []);
  assert.deepEqual(await rules(), initial);
  await page.click('#apply');
  await message('declined');
  assert.deepEqual(await rules(), initial);
  await page.evaluate(() => { fx.allow = true; });
  await page.click('#apply');
  await message('saved');
  const updated = await rules();
  assert.deepEqual(updated[1].condition.requestDomains, ['refreshed.example']);
  await page.click('#disconnect');
  await message('disconnected');
  await page.reload();
  await page.waitForSelector('#subscribe:enabled');
  assert.equal(await page.isVisible('#refresh'), false);
  assert.deepEqual(await rules(), updated);
  assert.deepEqual(errors, []);
});
