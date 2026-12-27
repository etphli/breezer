// Sidebar controls only. The separate candidate test requires actual SiteInstances.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from './ai/node_modules/playwright/index.mjs';

const source = new URL('../features/ai/extension/', import.meta.url);
const { validateContainers } = await import(new URL('containers.js', source));
const a = { name: 'Work', color: 'Mint', id: crypto.randomUUID() };
const b = { name: 'Home', color: 'Dusk', id: crypto.randomUUID() };
test('distinct local UUIDs, visible names and bounded colours', () => {
  assert.deepEqual(validateContainers([a, b]), [a, b]);
  for (const patch of [{ id: a.id }, { id: 'default' }, { color: 'red' }, { name: 'ｗＯＲｋ' },
    { name: 'WORK' }, { name: 'Work\u034f' }, { name: '\u2800' }, { color: ['Mint'] }, { name: 'Regular tabs' }, { name: '\u202eHome' }, { name: 'x'.repeat(25) }]) {
    assert.throws(() => validateContainers([a, { ...b, ...patch }]));
  }
});

test('sidebar offers explicit choices and rechecks the active native identity', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 218, height: 560 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('.js')) {
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('.' + pathname, source), 'utf8') });
    }
    return route.fulfill({ contentType: 'text/html', body: '<html data-tone="mint"><body><div class="sidebar"><footer id="space-dock"></footer></div></body></html>' });
  });
  await page.goto('http://localhost/');
  await page.addStyleTag({ path: 'features/ai/extension/workspace.css' });
  await page.addStyleTag({ path: new URL('containers.css', source).pathname });
  await page.evaluate(async () => {
    const { mountContainers } = await import('/containers.js');
    mountContainers({ api: {} });
    if (document.querySelector('#tab-containers')) throw Error('Unbacked controls');
    const events = {};
    const listener = name => ({ addListener: callback => { events[name] = callback; } });
    const state = window.state = { events, calls: [], reads: 0, identities: 0,
      local: { breezerExperiments: { tabContainers: true } }, tab: {
      tabId: 9, documentId: 'D1', containerId: '', url: 'https://example.test/account',
    } };
    const runtime = {};
    mountContainers({ windowId: 4, api: {
      runtime,
      storage: {
        local: {
          get: async key => {
            if (key === 'breezer.tab-containers.v1') state.reads++;
            return state.local;
          },
          set: async obj => Object.assign(state.local, obj),
          onChanged: listener('localStorage'),
        },
        onChanged: listener('storage'),
      },
      tabs: { onActivated: listener('active'), onReplaced: listener('replace'), onUpdated: listener('update') },
      breezerPrivate: {
        getTabContainer(done) { state.identities++; done({ ...state.tab }); },
        openTabContainer(...args) {
          const done = args.pop();
          state.calls.push(args);
          runtime.lastError = state.error ? { message: 'The page changed.' } : undefined;
          done();
          delete runtime.lastError;
        },
      },
    } });
  });
  const launcher = page.locator('#tab-containers');
  const blank = page.locator('[data-action=blank]');
  const move = page.locator('[data-action=move]');
  const dialog = page.locator('dialog');
  const save = page.getByText('Save container', { exact: true });
  await launcher.waitFor();
  await page.evaluate(() => {
    for (let i = 0; i < 100; i++) state.events.update(9, { status: 'complete' }, { windowId: 4, active: true });
  });
  assert.deepEqual(await page.evaluate(() => [state.reads, state.identities]), [1, 101]);
  await launcher.click();
  assert.equal(await page.evaluate(() => state.reads), 2, 'opening the picker always revalidates labels');
  assert.ok(await blank.isDisabled());
  await page.fill('#container-name', 'Work');
  await page.selectOption('#container-color', 'Mint');
  await save.click();
  await page.waitForFunction(() => !document.querySelector('[data-action=blank]').disabled);
  const id = await page.inputValue('#container-destination');
  assert.match(id, /^[a-f0-9-]{36}$/);
  await blank.click();
  assert.deepEqual(await page.evaluate(() => state.calls), [[id, 'blank', 9, 'D1', '']]);
  await page.evaluate(id => {
    state.tab.containerId = id;
    state.events.active({ windowId: 4 });
  }, id);
  await page.getByText('Work', { exact: true }).waitFor();
  await launcher.click();
  await page.selectOption('#container-destination', id);
  assert.ok(await move.isDisabled());
  await page.selectOption('#container-destination', '');
  await page.evaluate(() => { state.error = true; });
  await move.click();
  await page.getByText('The page changed.').waitFor();
  assert.deepEqual(await page.evaluate(() => state.calls.at(-1)), ['', 'move', 9, 'D1', 'https://example.test/account']);
  await page.locator('summary').click();
  await page.fill('#container-name', 'work');
  await save.click();
  await page.getByText('Choose a distinct container name.').waitFor();
  assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
  await page.evaluate(() => state.events.active({ windowId: 5 }));
  assert.ok(await dialog.isVisible());
  await page.evaluate(() => {
    state.tab.containerId = crypto.randomUUID();
    state.events.active({ windowId: 4 });
  });
  await page.getByText('Unlisted container', { exact: true }).waitFor();
  assert.ok(!await dialog.isVisible());
  await page.evaluate(() => {
    state.tab.url = 'https://example.test/p?code=synthetic#secret';
    state.events.replace();
  });
  await launcher.click();
  await page.selectOption('#container-destination', id);
  const consent = page.getByRole('checkbox', { name: /include the query/i });
  assert.ok(await blank.isEnabled());
  assert.ok(await move.isDisabled());
  assert.ok(await page.locator('[data-action=copy]').isDisabled());
  assert.ok(!await dialog.evaluate(d => d.innerText.includes('synthetic')));
  await consent.check();
  assert.ok(await move.isEnabled());
  await page.selectOption('#container-destination', '');
  assert.ok(!await consent.isChecked());
  await consent.check();
  await page.locator('[data-action=copy]').click();
  assert.deepEqual(await page.evaluate(() => state.calls.at(-1)),
    ['', 'copyWithDetails', 9, 'D1', 'https://example.test/p?code=synthetic#secret']);
  await page.keyboard.press('Escape');
  await launcher.click();
  assert.ok(!await consent.isChecked());
  await page.evaluate(() => {
    state.tab.url = '';
    state.events.replace();
    document.documentElement.dataset.scheme = 'dark';
  });
  await launcher.click();
  assert.ok(!await move.isVisible());
  await page.keyboard.press('Escape');
  assert.ok(!await dialog.isVisible());
  await page.evaluate(() => {
    const key = 'breezer.tab-containers.v1';
    const [saved] = state.local[key];
    state.tab.containerId = saved.id;
    state.local[key] = [{ ...saved, name: 'Updated elsewhere' }];
    state.events.storage({ [key]: { newValue: state.local[key] } }, 'local');
  });
  await page.getByText('Updated elsewhere', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
