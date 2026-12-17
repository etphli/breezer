import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function open(t, options = {}) {
  const page = await (await suite.browser()).newPage();
  t.after(() => page.close());
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(4000);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true, ...options });
  await page.goto(await suite.base() + '/browser-setup.html');
  await page.waitForFunction(() => !document.querySelector('#status').textContent.startsWith('Reading'));
  return page;
}

test('preset previews are reversible and apply only reviewed changes', { skip }, async t => {
  const page = await open(t);
  const before = await page.evaluate(() => fx.local['workspace.v1']);
  for (const [source, tabs] of Object.entries({
    Arc: 'expanded', Dia: 'top', Zen: 'compact', Chrome: 'top',
    Safari: 'top', Firefox: 'top', Brave: 'top', Edge: 'top',
  })) {
    await page.selectOption('#source', source);
    assert.equal(await page.getAttribute('#preview', 'data-tabs'), tabs);
  }
  await page.selectOption('#source', '');
  assert.equal(await page.isDisabled('button'), true);
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
  await page.selectOption('#source', 'Chrome');
  await page.selectOption('#display', 'short');
  await page.evaluate(() => Object.assign(fx.appearance, { theme: '#aabbcc', sidebarWidth: 315 }));
  await captureScreenshot(page, { path: evidenceDir() + '/browser-setup.png', fullPage: true });
  await page.click('button');
  await page.getByText('Layout applied.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls), [['setAppearance', { layout: 'top', centeredAddressBar: false }]]);
  assert.deepEqual(await page.evaluate(() => fx.local['workspace.v1']), before);
  assert.ok(await page.evaluate(() => fx.local['appearance.rev']));
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.inputValue('#tabs'), 'top');
  assert.equal(await page.inputValue('#position'), 'left');
  assert.equal(await page.evaluate(() => fx.appearance.theme), '#aabbcc');
  await page.setViewportSize({ width: 320, height: 740 });
  await page.selectOption('#source', 'Zen');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.click('button');
  await page.getByText('Layout applied.').waitFor();
  assert.equal(await page.evaluate(() => fx.appearance.sidebarMode), 'compact');
});

test('conflicting edits require review before writing', { skip }, async t => {
  const page = await open(t);
  await page.selectOption('#tabs', 'compact');
  await page.evaluate(() => { fx.appearance.sidebarMode = 'autoHide'; });
  await page.click('button');
  await page.getByText(/changed elsewhere/).waitFor();
  assert.equal(await page.inputValue('#tabs'), 'autoHide');
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
});

test('missing or rejecting native integration never reports success', { skip }, async t => {
  const unavailable = await open(t, { bridge: false });
  assert.equal(await unavailable.isDisabled('#source'), true);
  assert.equal(await unavailable.isVisible('#browsing'), false);
  const page = await open(t, { bridgeFails: true });
  await page.selectOption('#source', 'Safari');
  await page.click('button');
  await page.getByText(/Couldn’t confirm/).waitFor();
  assert.equal(await page.isEnabled('button'), true);
  assert.equal(await page.evaluate(() => fx.appearance.layout), 'sidebar');
});

test('search and startup save independently of preset previews', { skip }, async t => {
  const page = await open(t);
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      let selected = 'a';
      let startup = 5;
      chrome.breezerPrivate.getSearchEngines = async () => ({
        selected, engines: [{ id: 'a', name: 'First' }, { id: 'b', name: 'Second' }],
      });
      chrome.breezerPrivate.setSearchEngine = async value => { fx.calls.push(['search', value]); selected = value; };
      chrome.settingsPrivate = {
        getPref(key, done) { done({ type: 'NUMBER', value: startup }); },
        setPref(key, value, location, done) { fx.calls.push([key, value]); startup = value; done(true); },
      };
    });
  });
  await page.reload();
  await page.selectOption('#source', 'Edge');
  await page.selectOption('#browser-search-engine', 'b');
  await page.selectOption('#browser-startup', '1');
  assert.deepEqual(await page.evaluate(() => fx.calls), [['search', 'b'], ['session.restore_on_startup', 1]]);
});
