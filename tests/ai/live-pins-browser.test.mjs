import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, serve, skip } from './browser-test-utils.mjs';

test('focus and move a live pin between real sidebars without losing the document or playback', { skip, timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'breezer-live-pins-'));
  const { base, close } = await serve({ handle(_, res) {
    res.setHeader('content-type', 'text/html');
    res.end('<input value="initial">');
    return true;
  } });
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(dir, { recursive: true, force: true }); });
  await cp(extensionRoot, dir, { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    name: 'Breezer live pins fixture', manifest_version: 3, version: '1.0', permissions: ['tabs', 'storage'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(dir, 'worker.js'), `
    import { livePinActions } from './live-pins.js';
    import { WorkspaceStore, addEntry } from './workspace-store.js';
    Object.assign(self, { livePinActions, addEntry, workspace: new WorkspaceStore({ storage: chrome.storage }) });
  `);
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: dir });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(base + '/form');
  const pin = await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    const pinned = await chrome.tabs.update(tab.id, { pinned: true });
    const entry = await self.workspace.transact(({ store }) => self.addEntry(store, store.spaces[0].id, { url }));
    await self.workspace.reconcile({ tabs: [pinned] });
    return { entry, id: tab.id, windowId: tab.windowId };
  }, page.url());

  // The live document has moved beyond the pin's saved address.
  await page.goto(base + '/draft');
  await page.fill('input', 'Keep this draft');
  await page.evaluate(async () => {
    const audio = document.createElement('audio');
    audio.muted = true;
    const context = new AudioContext();
    const stream = context.createMediaStreamDestination();
    const tone = context.createOscillator();
    tone.connect(stream);
    tone.start();
    audio.srcObject = stream.stream;
    document.body.append(audio);
    await audio.play();
  });
  const input = await page.locator('input').elementHandle();
  const before = await worker.evaluate(async pin => {
    await chrome.tabs.create({ windowId: pin.windowId, active: true, url: 'about:blank' });
    const destination = await chrome.windows.create({ type: 'normal', focused: true, url: 'about:blank' });
    return {
      destination: destination.id, active: (await chrome.tabs.get(pin.id)).active,
      windows: (await chrome.windows.getAll()).map(w => w.type),
      ids: (await chrome.tabs.query({})).map(t => t.id).sort(),
    };
  }, pin);
  assert.deepEqual(before.windows, ['normal', 'normal']);
  assert.equal(before.active, false);
  assert.notEqual(before.destination, pin.windowId);

  const after = await worker.evaluate(async ({ pin, destination }) => {
    const messages = [];
    // Headless Chrome can report both windows focused. Observe the real
    // update request and its result without relying on OS focus ordering.
    const focus = [];
    const windows = {
      getAll: options => chrome.windows.getAll(options),
      async update(id, options) {
        const result = await chrome.windows.update(id, options);
        focus.push({ id, options, resultId: result.id });
        return result;
      },
    };
    const api = { windows, tabs: chrome.tabs, storage: chrome.storage, runtime: chrome.runtime, extension: chrome.extension };
    const [action] = self.livePinActions({
      entry: pin.entry, state: { windowId: destination }, api, workspace: self.workspace,
      showToast: message => messages.push(message),
    });
    await action.run();
    const key = 'workspace.audio-jump.' + pin.windowId;
    return {
      messages, focus, tab: await chrome.tabs.get(pin.id),
      reveal: (await chrome.storage.session.get(key))[key],
      ids: (await chrome.tabs.query({})).map(t => t.id).sort(),
    };
  }, { pin, destination: before.destination });
  assert.deepEqual(after.messages, []);
  assert.deepEqual(after.focus, [{ id: pin.windowId, options: { focused: true }, resultId: pin.windowId }]);
  assert.equal(after.tab.windowId, pin.windowId);
  assert.equal(after.tab.active, true);
  assert.equal(after.tab.pinned, true);
  assert.equal(after.reveal, pin.id);
  assert.deepEqual(after.ids, before.ids);
  assert.equal(await input.inputValue(), 'Keep this draft');

  const row = `[data-key="e:${pin.entry.id}"]`;
  async function sidebar(windowId) {
    const sidebar = await context.newPage();
    await sidebar.goto(`chrome-extension://${id}/workspace.html#/sidebar?w=${windowId}`);
    await sidebar.locator(row).waitFor({ timeout: 4000 });
    return sidebar;
  }
  const sender = await sidebar(pin.windowId);
  const receiver = await sidebar(before.destination);
  await sender.locator(row + ':not(.asleep)').waitFor({ timeout: 3000 });
  await receiver.locator(row + '.asleep').click({ button: 'right' });
  const ids = () => worker.evaluate(async () => (await chrome.tabs.query({})).map(t => t.id).sort());
  const original = await ids();
  await page.waitForFunction(() => document.querySelector('audio').currentTime > 0, null, { timeout: 3000 });
  await receiver.getByText('Move live pin here', { exact: true }).click({ timeout: 3000 });
  await receiver.locator(row + '.active:not(.asleep)').waitFor({ timeout: 4000 });
  await sender.locator(row + '.asleep').waitFor({ timeout: 3000 });
  const time = await page.locator('audio').evaluate(audio => audio.currentTime);
  await page.waitForFunction(time => {
    const audio = document.querySelector('audio');
    return !audio.paused && audio.currentTime > time + 0.25;
  }, time, { timeout: 3000 });
  const moved = await worker.evaluate(async id => ({
    tab: await chrome.tabs.get(id),
    record: (await self.workspace.readMembers()).tabs[id],
  }), pin.id);
  assert.equal(moved.tab.windowId, before.destination);
  assert.equal(moved.tab.active, true);
  assert.equal(moved.tab.pinned, true);
  assert.equal(moved.record.e, pin.entry.id);
  assert.deepEqual(await ids(), original);
  assert.equal(await input.inputValue(), 'Keep this draft');

  // A real unpin in the receiving window must still release membership.
  await worker.evaluate(id => chrome.tabs.update(id, { pinned: false }), pin.id);
  await receiver.locator(row + '.asleep').waitFor({ timeout: 3000 });
  await receiver.waitForFunction(async id => {
    const key = 'workspace.members.v1';
    const record = (await chrome.storage.local.get(key))[key].tabs[id];
    return record && !record.e;
  }, pin.id, { timeout: 3000 });
});
