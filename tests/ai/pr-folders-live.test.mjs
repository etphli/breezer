import test from 'node:test';
import assert from 'node:assert/strict';
import { addEntry, defaultStore, moveNode, removeNode, renameNode } from '../../features/ai/extension/workspace-store.js';
import { registerPrFolders } from '../../features/ai/extension/pr-folders.js';
import { launch, skip } from './browser-test-utils.mjs';

async function fixture(t) {
  const browser = await launch();
  t.after(() => browser.close());
  const store = defaultStore();
  store.spaces.push({ ...store.spaces[0], id: 'work', name: 'Work', pinned: [] });
  const data = { 'workspace.v1': store, 'workspace.window.2': { activeSpaceId: 'work' }, 'prFolders.excluded.org/skip': true };
  let writes = 0;
  const area = {
    async get(keys) { return structuredClone(Object.fromEntries([keys].flat().map(key => [key, data[key]]))); },
    async set(values) { writes++; Object.assign(data, structuredClone(values)); },
    async remove(key) { delete data[key]; },
  };
  const pages = new Map();
  let click, receive, removed, afterRead, scans = 0;
  const restart = () => registerPrFolders({
    runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(fn) { receive = fn; } } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    tabs: {
      async get(id) { return pages.get(id).tab; },
      async update(id, { url }) {
        const { tab, page } = pages.get(id);
        await page.goto(url);
        tab.url = page.url();
      },
      onRemoved: { addListener(fn) { removed = fn; } },
    },
    scripting: { async executeScript({ target, func, args }) {
      const { page, documentId } = pages.get(target.tabId);
      if (target.documentIds && !target.documentIds.includes(documentId)) throw Error('Document gone');
      if (func.name === 'readPullRequests' && !args[2]) scans++;
      const result = await page.evaluate(({ source, args }) => (0, eval)('(' + source + ')')(...args),
        { source: String(func), args });
      if (func.name === 'readPullRequests' && !args[2]) await afterRead?.();
      return [{ documentId, result }];
    } },
    storage: { session: area, local: area },
  });
  restart();
  async function open(id, path = 'pulls') {
    const page = await browser.newPage();
    const url = 'https://github.com/' + path + '?q=private-filter';
    const tab = { id, windowId: 2, url, active: true };
    const documentId = 'doc-' + id;
    pages.set(id, { tab, page, documentId });
    await page.route('**/*', route => route.request().url() === url ? route.fulfill({
      contentType: 'text/html', body: '<main><li><a href="/org/skip/pull/1">Excluded</a></li></main>',
    }) : route.abort());
    await page.goto(url);
    const send = (message, patch = {}) => new Promise(resolve => {
      if (!receive(message, { tab: { ...tab }, frameId: 0, documentId, url: page.url(), ...patch }, resolve)) resolve();
    });
    await page.exposeFunction('notifyWorker', send);
    await page.evaluate(() => {
      window.chrome ??= {};
      window.chrome.runtime = { sendMessage: window.notifyWorker };
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });
    return {
      page, tab, send,
      async login(name) {
        await page.evaluate(login => {
          let meta = document.querySelector('meta[name="user-login"]');
          if (!meta) {
            meta = document.createElement('meta');
            meta.name = 'user-login';
            document.head.append(meta);
          }
          meta.content = login;
        }, name);
      },
      click: action => click({ menuItemId: 'breezer-pr-' + action, pageUrl: tab.url }, { ...tab }),
      async add(number) {
        await page.locator('main').evaluate((main, n) => {
          main.insertAdjacentHTML('beforeend', '<li><a href="/org/app/pull/' + n + '">Change ' + n + '</a></li>');
        }, number);
      },
      async hide(value) {
        await page.evaluate(hidden => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
          document.dispatchEvent(new Event('visibilitychange'));
        }, value);
      },
    };
  }
  const folder = () => data['workspace.v1'].spaces[1].pinned[0];
  async function until(predicate) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail('Expected PR update did not arrive');
  }
  return { data, folder, open, restart, until, onRead(fn) { afterRead = fn; }, scans: () => scans, writes: () => writes, close: id => removed(id) };
}

test('visible changes respect exclusions, completed state and user edits through worker restart', { skip }, async t => {
  const { data, folder, open, restart, until, scans } = await fixture(t);
  const list = await open(8);
  for (const n of [1, 2, 3, 4]) await list.add(n);
  assert.equal(scans(), 0);
  await list.click('live-unfinished');
  await until(() => folder()?.children.length === 4);
  assert.equal(data['workspace.v1'].spaces[0].pinned.length, 0);
  assert.ok(!JSON.stringify(data).includes('private-filter'));
  const [dismissed, renamed, moved] = folder().children;
  const store = data['workspace.v1'];
  removeNode(store, dismissed.id);
  renameNode(store, renamed.id, 'Mine');
  moveNode(store, moved.id, { spaceId: 'space-default' });
  const manual = addEntry(store, 'work', { url: 'https://example.org/' }, { folderId: folder().id });
  restart();
  await list.hide(true);
  const before = scans();
  await list.add(5);
  await list.page.locator('a[href$="/4"]').evaluate(a => a.setAttribute('aria-label', 'Merged'));
  await list.page.waitForTimeout(400);
  assert.equal(scans(), before);
  await list.hide(false);
  await until(() => folder().children[0].url.endsWith('/5'));
  assert.deepEqual(folder().children.slice(1), [renamed, manual]);
  assert.deepEqual(data['workspace.v1'].spaces[0].pinned, [moved]);
  await list.add(6);
  await until(() => folder().children.length === 4);
  assert.deepEqual(folder().children.slice(2), [renamed, manual]);
  removeNode(data['workspace.v1'], folder().id);
  const ungrouped = structuredClone(data['workspace.v1'].spaces[1].pinned);
  await list.add(7);
  await list.page.waitForTimeout(400);
  assert.deepEqual(data['workspace.v1'].spaces[1].pinned, ungrouped);
});

test('one document owns live updates, with stale messages, space changes, navigation and stop guarded', { skip }, async t => {
  const { open, data, folder, until, scans, close } = await fixture(t);
  const first = await open(8);
  const second = await open(9);
  await first.add(1);
  await first.click('live');
  await until(() => folder()?.children.length === 1);
  const old = { type: 'pr-list-changed', token: data['prFolders.live'].token };
  await second.add(2);
  await second.click('live');
  await until(() => folder().children[0].url.endsWith('/2'));
  assert.equal(await first.page.evaluate(() => !!window.breezerPrList), false);
  const current = { ...old, token: data['prFolders.live'].token };
  const before = scans();
  await first.send(old);
  await second.send(old);
  await second.send(current, { frameId: 1 });
  await second.send(current, { documentId: 'other' });
  assert.equal(scans(), before);
  data['workspace.window.2'].activeSpaceId = 'space-default';
  await second.add(3);
  await second.send(current);
  assert.equal(folder().children.length, 1);
  assert.deepEqual(data['workspace.v1'].spaces[0].pinned, []);
  data['workspace.window.2'].activeSpaceId = 'work';
  await second.page.evaluate(() => history.pushState({}, '', '/pulls?q=different'));
  second.tab.url = second.page.url();
  await second.send(current);
  assert.equal(folder().children.length, 1);
  assert.equal(await second.page.evaluate(() => !!window.breezerPrList), false);
  await second.click('live');
  await second.click('stop');
  assert.equal(data['prFolders.live'], undefined);
  assert.equal(await second.page.evaluate(() => !!window.breezerPrList), false);
  await first.click('live');
  await close(8);
  assert.equal(data['prFolders.live'], undefined);
});

test('hiding or stopping after a scan cancels the pending write', { skip }, async t => {
  const { open, data, folder, onRead } = await fixture(t);
  const list = await open(8);
  await list.add(1);
  await list.click('live');
  const message = { type: 'pr-list-changed', token: data['prFolders.live'].token };
  onRead(() => list.hide(true));
  await list.send(message);
  assert.equal(folder(), undefined);
  let stopped;
  onRead(() => { stopped = list.click('stop'); });
  await list.hide(false);
  await list.send(message);
  await stopped;
  assert.equal(data['prFolders.live'], undefined);
  assert.equal(folder(), undefined);
});

test('only rendered dependency links order visible results and live edits retain pin identities', { skip }, async t => {
  const { open, folder, until } = await fixture(t);
  const list = await open(8);
  await list.page.locator('main').evaluate(main => {
    main.innerHTML = `
      <li><a href="/org/app/pull/3">Top</a><a rel="depends-on" href="/Org/App/pull/2?secret">#2</a></li>
      <li><a href="/org/app/pull/4">Depends on #1</a><a hidden rel="depends-on" href="/org/app/pull/1">#1</a></li>
      <li><span aria-label="Depends on"><a href="/org/app/pull/1">#1</a></span><a href="/org/app/pull/2">Middle</a></li>
      <li><a href="/org/app/pull/1">Base</a></li>
      <li><a href="/org/app/pull/5">Other</a><a rel="depends-on" href="/other/app/pull/1">#1</a></li>`;
  });
  await list.click('live');
  await until(() => folder()?.children.length === 5);
  const order = () => folder().children.map(entry => entry.url.split('/').pop());
  assert.deepEqual(order(), ['1', '2', '3', '4', '5']);
  assert.equal(folder().children[0].title, 'org/app#1 · Base');
  const ids = folder().children.map(entry => entry.id).sort();
  await list.page.locator('a[rel="depends-on"]').first().evaluate(link => link.remove());
  await until(() => order()[0] === '3');
  assert.deepEqual(order(), ['3', '4', '1', '2', '5']);
  assert.deepEqual(folder().children.map(entry => entry.id).sort(), ids);
});

test('manual stack order is local to the repository, reversible and limited to visible PRs', { skip }, async t => {
  const { open, folder, data, restart } = await fixture(t);
  const list = await open(8, 'Org/App/pulls');
  for (const n of [3, 4, 2, 1]) await list.add(n);
  async function enter(text) {
    list.page.once('dialog', dialog => text === null ? dialog.dismiss() : dialog.accept(text));
    await list.click('stack');
  }
  await enter('#1, 2, 9, 3');
  assert.deepEqual(data['prFolders.stack.org/app'], ['1', '2', '9', '3']);
  assert.equal(folder(), undefined);
  restart();
  await enter('2,2');
  await enter(null);
  await list.click('refresh');
  const order = () => folder().children.map(entry => entry.url.split('/').pop());
  assert.deepEqual(order(), ['1', '2', '3', '4']);
  renameNode(data['workspace.v1'], folder().children[1].id, 'My review');
  await list.click('refresh');
  assert.deepEqual(order(), ['1', '3', '4', '2']);
  await enter('');
  await list.click('refresh');
  assert.deepEqual(order(), ['3', '4', '1', '2']);
  assert.equal(folder().children.at(-1).customTitle, 'My review');
  assert.equal(data['prFolders.stack.org/app'], undefined);
});

test('two logins keep separate folders, stack orders and exclusions across restarts', { skip }, async t => {
  const { open, data, restart } = await fixture(t);
  const a = await open(8, 'org/app/pulls');
  const b = await open(9, 'org/app/pulls');
  await a.login('Alice');
  await b.login('Bob');
  for (const list of [a, b]) {
    await list.add(2);
    await list.add(1);
  }
  const folders = () => data['workspace.v1'].spaces[1].pinned;
  a.page.once('dialog', dialog => dialog.accept('1, 2'));
  await a.click('stack');
  await a.click('refresh');
  const alice = folders()[0];
  const urls = folder => folder.children.map(e => e.url.split('/').pop());
  assert.deepEqual(urls(alice), ['1', '2']);
  renameNode(data['workspace.v1'], alice.id, 'My reviews');
  renameNode(data['workspace.v1'], alice.children[0].id, 'Keep me');
  await a.click('exclude');
  restart();
  await b.click('refresh');
  assert.equal(folders().length, 2);
  const bob = folders().find(f => f.id !== alice.id);
  assert.deepEqual(urls(bob), ['2', '1']);
  assert.deepEqual(folders().find(f => f.id === alice.id), alice);
  await a.login('alice');
  await a.click('refresh');
  const reviews = () => folders().find(f => f.id === alice.id);
  assert.equal(reviews().name, 'My reviews');
  assert.deepEqual(reviews().children, [alice.children[0]]);
  await a.click('restore');
  await a.click('refresh');
  assert.deepEqual(urls(reviews()), ['2', '1']);
  assert.deepEqual(folders().find(f => f.id === bob.id), bob);
  assert.ok(!JSON.stringify(data).includes('private-filter'));
});

test('offline and failed lists preserve last good results and recover when visible', { skip }, async t => {
  const { open, folder, until, data } = await fixture(t);
  const list = await open(8);
  await list.login('Alice');
  await list.add(1);
  await list.click('refresh');
  const saved = structuredClone(folder());
  await list.page.context().setOffline(true);
  await list.add(2);
  await list.click('refresh');
  assert.deepEqual(folder(), saved);
  assert.match(await list.page.getByRole('status').last().innerText(), /offline/i);
  await list.page.context().setOffline(false);
  await list.page.locator('main').evaluate(main => main.insertAdjacentHTML('afterbegin',
    '<div role="alert">There was an error loading pull requests.</div>'));
  await list.click('unfinished');
  assert.deepEqual(folder(), saved);
  await list.page.getByRole('alert').evaluate(el => el.remove());
  await list.click('live');
  await until(() => folder().children.length === 2);
  await list.page.context().setOffline(true);
  await list.add(3);
  await list.send({ type: 'pr-list-changed', token: data['prFolders.live'].token });
  assert.equal(folder().children.length, 2);
  await list.page.waitForTimeout(350);
  await list.page.context().setOffline(false);
  await until(() => folder().children.length === 3);
});

test('a login change during or after a scan requires a fresh opt-in', { skip }, async t => {
  const { open, data, folder, onRead, until } = await fixture(t);
  const list = await open(8);
  await list.login('Alice');
  await list.add(1);
  await list.click('live');
  await until(() => folder()?.children.length === 1);
  const saved = structuredClone(data['workspace.v1']);
  const change = { type: 'pr-list-changed', token: data['prFolders.live'].token };
  await list.add(2);
  onRead(() => list.login('Bob'));
  await list.send(change);
  assert.deepEqual(data['workspace.v1'], saved);
  onRead(undefined);
  await list.send(change);
  assert.deepEqual(data['workspace.v1'], saved);
  await list.login('');
  await list.click('refresh');
  assert.deepEqual(data['workspace.v1'], saved);
});

test('return navigates only a current, bound PR tab to the canonical saved URL', { skip }, async t => {
  const { open, data, folder, restart } = await fixture(t);
  const list = await open(8);
  await list.login('Alice');
  await list.add(42);
  await list.click('refresh');
  const entry = folder().children[0];
  const original = 'https://github.com/org/app/pull/42';
  await list.page.route(original, route => route.fulfill({ contentType: 'text/html', body: 'Original PR' }));
  await list.page.evaluate(() => history.pushState({}, '', '/org/app/pull/42/files?private-filter'));
  list.tab.url = list.page.url();
  const record = data['workspace.members.v1'].tabs[8] = { s: 'work', e: entry.id, k: 'old', u: list.tab.url };
  restart();
  await list.click('return');
  assert.equal(list.page.url(), list.tab.url);
  assert.notEqual(list.page.url(), original);
  record.k = data['workspace.session'];
  list.tab.pendingUrl = 'https://example.org/';
  await list.click('return');
  assert.notEqual(list.page.url(), original);
  delete list.tab.pendingUrl;
  renameNode(data['workspace.v1'], entry.id, 'Mine');
  await list.click('return');
  assert.equal(list.page.url(), original);
  assert.equal(await list.page.locator('body').innerText(), 'Original PR');
});

test('one-shot refresh cannot follow a space change or write a partial scan after going offline', { skip }, async t => {
  const { open, data, onRead } = await fixture(t);
  const list = await open(8);
  await list.login('Alice');
  await list.add(1);
  const saved = structuredClone(data['workspace.v1']);
  onRead(() => { data['workspace.window.2'].activeSpaceId = 'space-default'; });
  await list.click('refresh');
  assert.deepEqual(data['workspace.v1'], saved);
  data['workspace.window.2'].activeSpaceId = 'work';
  onRead(() => list.page.context().setOffline(true));
  await list.click('refresh');
  assert.deepEqual(data['workspace.v1'], saved);
});

test('signed-in live updates coalesce changes, skip unchanged writes and honour dismissals until refresh', { skip }, async t => {
  const { open, data, folder, until, writes, scans } = await fixture(t);
  const list = await open(8);
  await list.login('Bob');
  await list.page.locator('main').evaluate(main => main.insertAdjacentHTML('beforeend', `
    <li><a href="/org/app/pull/2">Top</a><a rel="depends-on" href="/org/app/pull/1">#1</a></li>
    <li><span hidden aria-label="Merged"></span><a href="/org/app/pull/1">Base</a></li>
    <li hidden><a href="/org/app/pull/3">Hidden</a></li>
    <li><span aria-label="Closed pull request"></span><a href="/org/app/pull/4">Closed</a></li>`));
  await list.click('live-unfinished');
  await until(() => folder()?.children.length);
  const order = () => folder().children.map(e => e.url.split('/').pop());
  assert.deepEqual(order(), ['1', '2']);
  const change = { type: 'pr-list-changed', token: data['prFolders.live'].token };
  const before = writes();
  await list.send(change);
  assert.equal(writes(), before);
  const priorScans = scans();
  removeNode(data['workspace.v1'], folder().children[0].id);
  await list.page.locator('main').evaluate(main => {
    for (let i = 0; i < 100; i++) main.className = 'change-' + i;
    main.querySelector('a[href$="/2"]').setAttribute('aria-label', 'Merged');
  });
  await until(() => !folder().children.length);
  assert.equal(scans() - priorScans, 1);
  await list.click('unfinished');
  assert.deepEqual(order(), ['1']);
  assert.equal(data['prFolders.live'], undefined);
});

test('clearing an error banner outside main resumes live updates without another list change', { skip }, async t => {
  const { open, folder, until, scans } = await fixture(t);
  const list = await open(8);
  await list.login('Alice');
  await list.add(1);
  await list.click('live');
  await until(() => folder()?.children.length === 1);
  for (const action of ['remove', 'hide', 'wrapper']) {
    const before = scans();
    await list.page.evaluate(() => document.body.insertAdjacentHTML('afterbegin',
      '<section><div data-testid="error-banner">Please try again</div></section>'));
    const count = folder().children.length;
    await list.add(count + 1);
    await until(() => scans() > before);
    assert.equal(folder().children.length, count);
    await list.page.locator('[data-testid="error-banner"]').first().evaluate((element, action) => {
      if (action === 'remove') element.remove();
      else if (action === 'wrapper') element.parentElement.hidden = true;
      else element.hidden = true;
    }, action);
    await until(() => folder().children.length === count + 1);
  }
});
