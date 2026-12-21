import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenshot, chromium, evidenceDir, executablePath, extensionRoot, serve, skip } from './browser-test-utils.mjs';

test('media tools require a context action and respect the selected document', { skip, timeout: 60000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-media-'));
  const { base, close } = await serve({ handle(url, res) {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Player</title><input><video controls muted autoplay></video>
      <script>
        const video = document.querySelector('video');
        const canvas = document.createElement('canvas');
        video.srcObject = canvas.captureStream();
        canvas.getContext('2d').fillRect(0,0,300,150);
      </script>`);
    return true;
  } });
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['media-tools.js', 'media-tools-sites.js']) await copyFile(join(extensionRoot, file), join(folder, file));
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer media fixture', version: '1.0', manifest_version: 3,
    permissions: ['activeTab', 'scripting', 'storage', 'tabs', 'contextMenus'], action: {},
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), `
    import { registerMediaTools } from './media-tools.js';
    chrome.action.onClicked.addListener(() => {});
    registerMediaTools({ runtime: chrome.runtime, tabs: chrome.tabs, storage: chrome.storage, scripting: chrome.scripting,
      contextMenus: { remove: chrome.contextMenus.remove, create: chrome.contextMenus.create,
        onClicked: { addListener(fn) { globalThis.menu = fn; } } } });
  `);
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    viewport: { width: 850, height: 520 },
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(base);
  await page.waitForFunction(() => video.videoWidth && !video.paused);
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const { targetId } = targetInfos.find(info => info.url === page.url());
  await cdp.send('Extensions.triggerAction', { id, targetId });
  const open = (frameId = 0, srcUrl = '') => worker.evaluate(async ([tabId, frameId, srcUrl]) => {
    const tab = await chrome.tabs.get(tabId);
    await globalThis.menu({ menuItemId: 'breezer-media-tools', pageUrl: tab.url, frameId, srcUrl }, tab);
  }, [tabId, frameId, srcUrl]);
  const inspect = (selector, action = '') => worker.evaluate(async ([tabId, selector, action]) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, args: [selector, action], func: (selector, action) => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('html > div'));
      const node = root.querySelector(selector);
      if (typeof action === 'number') {
        node.selectedIndex = action;
        node.dispatchEvent(new Event('change'));
      }
      if (action === 'volume') {
        node.value = 27;
        node.dispatchEvent(new Event('input'));
      }
      if (action === 'click') node.click();
      if (action === 'focus') node.focus();
      return { index: node.selectedIndex, focused: root.activeElement === node, checked: node.checked, disabled: node.disabled, text: node.textContent };
    } });
    return result;
  }, [tabId, selector, action]);
  const host = page.locator('html > div');
  await open(1);
  assert.equal(await host.count(), 0);
  await page.focus('input');
  await open();
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
  assert.ok((await inspect('section > div button')).disabled);
  assert.equal((await inspect('small[hidden]')).text.includes('double-tap'), true);
  const auto = '[type=checkbox]';
  assert.equal((await inspect(auto)).checked, false);
  await captureScreenshot(page, { path: join(evidenceDir(), 'media-tools.png') });
  await inspect('[type=range]', 'volume');
  assert.deepEqual(await page.evaluate(() => [video.volume, video.muted, video.controls]), [0.27, true, true]);
  await page.evaluate(() => { video.volume = 0.72; });
  assert.equal((await inspect('output')).text, '72%');
  await inspect(auto, 'click');
  await open();
  assert.equal(await host.count(), 1);
  assert.equal((await inspect(auto)).checked, true);
  // Headless tabs can all remain visible. Simulate just the visibility
  // transition and check the browser's real PiP state from the page world.
  const transition = hidden => worker.evaluate(async ([tabId, hidden]) => {
    await chrome.scripting.executeScript({ target: { tabId }, args: [hidden], func: hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    } });
  }, [tabId, hidden]);
  const floating = state => page.waitForFunction(state => (document.pictureInPictureElement === video) === state, state);
  const badge = async expected => {
    const value = await worker.evaluate(async ([tabId, expected]) => {
      const key = 'breezer.media.pip';
      const session = chrome.storage.session;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing PiP update')), 3000);
        function check(value) {
          if (Boolean(value?.[tabId]) !== expected) return;
          clearTimeout(timer);
          session.onChanged.removeListener(changed);
          resolve(value || {});
        }
        function changed(changes) {
          if (changes[key]) check(changes[key].newValue);
        }
        session.onChanged.addListener(changed);
        session.get(key).then(saved => check(saved[key]));
      });
    }, [tabId, expected]);
    assert.deepEqual(Object.keys(value), expected ? [String(tabId)] : []);
    if (expected) assert.match(value[tabId], /^[0-9a-f-]+$/i);
  };
  await transition(true);
  await floating(true);
  await badge(true);
  await transition(false);
  await floating(false);
  await badge(false);
  await inspect('[title="Picture-in-picture"]', 'click');
  await floating(true);
  await badge(true);
  await transition(true);
  await transition(false);
  assert.equal((await inspect('[title="Picture-in-picture"]')).text, 'Return');
  await inspect('header button', 'click');
  await badge(false);
  assert.equal(await page.evaluate(() => document.pictureInPictureElement === video), true);
  await open();
  await badge(true);
  await inspect('[title="Picture-in-picture"]', 'click');
  await floating(false);
  await badge(false);
  await page.evaluate(() => { video.disablePictureInPicture = true; });
  assert.equal((await inspect('[title="Picture-in-picture"]')).disabled, true);
  await transition(true);
  await floating(false);
  await badge(false);
  await transition(false);
  await inspect(auto, 'click');
  await inspect('header button', 'click');
  assert.equal(await host.count(), 0);
  await page.reload();
  assert.equal(await host.count(), 0);
  await open();
  assert.equal((await inspect(auto)).checked, false);

  await page.waitForFunction(() => video.videoWidth && !video.paused);
  await inspect('[title="Picture-in-picture"]', 'click');
  await badge(true);
  await page.reload();
  await badge(false);

  // A silent PCM track supplies a real finite timeline without network media.
  await page.evaluate(async () => {
    video.srcObject = null;
    video.autoplay = false;
    video.width = 400;
    video.height = 240;
    const samples = 8000 * 30;
    const wav = new Uint8Array(44 + samples).fill(128);
    const header = new DataView(wav.buffer);
    wav.set(new TextEncoder().encode('RIFF    WAVEfmt '));
    wav.set(new TextEncoder().encode('data'), 36);
    for (const [offset, value] of [[4, samples + 36], [16, 16], [24, 8000], [28, 8000], [40, samples]]) {
      header.setUint32(offset, value, true);
    }
    for (const [offset, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) header.setUint16(offset, value, true);
    video.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject; });
    video.currentTime = 15;
  });
  const time = () => page.evaluate(() => video.currentTime);
  await page.focus('input');
  await open();
  assert.match((await inspect('small:not([hidden])')).text, /double-tap/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  assert.equal(await host.count(), 1);
  assert.equal(await time(), 15);
  await inspect('[type=range]', 'focus');
  const initialVolume = await page.evaluate(() => video.volume);
  await page.keyboard.press('ArrowLeft');
  assert.ok(await page.evaluate(() => video.volume) < initialVolume);
  await inspect('header button', 'focus');
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await time(), 15);
  await page.keyboard.press('ArrowRight');
  assert.equal(await time(), 25);
  await page.keyboard.press('Escape');
  assert.equal(await host.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');

  await page.focus('video');
  await open();
  assert.ok((await inspect('header button')).focused);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await time(), 15);
  await captureScreenshot(page, { path: join(evidenceDir(), 'media-tools-focus.png') });
  const taps = (...points) => page.evaluate(points => {
    const rect = video.getBoundingClientRect();
    return points.map(([x, y, move]) => {
      const touch = new Touch({ identifier: 1, target: video, clientX: rect.left + x, clientY: rect.top + y });
      const send = type => video.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch],
      }));
      send('touchstart');
      if (move) send('touchmove');
      return send('touchend');
    });
  }, points);
  const left = [45, 90], right = [350, 90], centre = [200, 90], controls = [350, 220];
  assert.deepEqual(await taps(left, right, centre, centre, controls, controls, [...left, true], left), Array(8).fill(true));
  assert.equal(await time(), 15);
  assert.deepEqual(await taps(right, right), [true, false]);
  assert.equal(await time(), 25);
  await taps(right, right);
  assert.equal(await time(), 30);
  await taps(left, left);
  assert.equal(await time(), 20);
  await page.keyboard.press('Enter');
  assert.equal(await host.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement === video), true);
  await taps(left, left);
  assert.equal(await time(), 20);

  // Distinct players can share a source. The clicked source sets the default
  // without excluding the other controls from the menu.
  const original = await page.evaluate(() => [video.currentTime, video.volume, video.muted, video.paused]);
  const source = await page.evaluate(async () => {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.title = 'Commentary';
    video.setAttribute('aria-label', 'Interview');
    const second = video.cloneNode();
    second.title = 'Alternate';
    second.removeAttribute('aria-label');
    second.src = URL.createObjectURL(await (await fetch(video.src)).blob());
    audio.src = video.src;
    document.body.append(audio, second);
    await Promise.all([audio, second].map(item => new Promise((resolve, reject) => {
      if (item.readyState >= HTMLMediaElement.HAVE_METADATA) return resolve();
      item.onloadedmetadata = resolve;
      item.onerror = reject;
    })));
    second.currentTime = 4;
    return second.src;
  });
  await open(0, source);
  const picker = 'select[aria-label="Media player"]';
  assert.equal((await inspect(picker)).index, 2);
  assert.match((await inspect(picker)).text, /Interview.*Commentary.*Alternate/);
  assert.equal((await inspect('header span')).text, '0:26 left');
  await captureScreenshot(page, { path: join(evidenceDir(), 'media-tools-players.png') });
  await inspect('section > div button', 'click');
  await inspect('[type=range]', 'volume');
  await inspect('section > div:nth-of-type(2) button', 'click');
  await taps(left, left);
  const states = () => page.evaluate(() => [...document.querySelectorAll('video,audio')].map(
    item => [item.currentTime, item.volume, item.muted, item.paused]));
  assert.deepEqual(await states(), [original, [0, 1, false, true], [0, 0.27, false, true]]);
  await inspect(picker, 1);
  assert.ok((await inspect('[title="Picture-in-picture"]')).disabled);
  await inspect('section > div button:nth-child(3)', 'click');
  assert.equal((await inspect('header span')).text, '0:20 left');
  await inspect('section > div button:nth-child(2)', 'click');
  await page.waitForFunction(() => !document.querySelector('audio').paused);
  await inspect('section > div button:nth-child(2)', 'click');
  assert.equal((await states())[0][0], 20);
  await page.evaluate(() => document.querySelector('audio').remove());
  assert.match((await inspect('section')).text, /Player removed/);
  assert.deepEqual((await states())[0], original);
  await inspect(picker, 0);
  assert.equal((await inspect('header span')).text, '0:10 left');
  await page.evaluate(() => document.querySelectorAll('video').forEach(item => item.remove()));
  assert.equal(await host.count(), 0);

  await page.reload();
  await page.waitForFunction(() => video.videoWidth && !video.paused);
  await page.evaluate(() => {
    const other = document.createElement('video');
    other.srcObject = video.srcObject;
    other.muted = true;
    document.body.append(other);
    canvas.getContext('2d').fillRect(0, 0, 300, 150);
  });
  await page.waitForFunction(() => document.querySelectorAll('video')[1].videoWidth);
  await open();
  await inspect('[title="Picture-in-picture"]', 'click');
  await badge(true);
  await inspect(picker, 1);
  assert.equal((await inspect('[title="Picture-in-picture"]')).disabled, true);
  await floating(true);
  await badge(true);
  await inspect(picker, 0);
  assert.equal((await inspect('[title="Picture-in-picture"]')).text, 'Return');
  await page.evaluate(() => document.querySelectorAll('video')[1].remove());
  assert.equal((await inspect('[title="Picture-in-picture"]')).text, 'Return');
  await worker.evaluate(tabId => chrome.windows.create({ tabId }), tabId);
  await floating(true);
  await badge(true);
  await page.close();
  await badge(false);
});

// A finite, silent WAV gives the panel a real timeline without network media.
const radioPage = `<!doctype html><title>Radio</title><audio controls></audio><script>
  const samples = 8000 * 30, wav = new Uint8Array(44 + samples).fill(128), view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode('RIFF    WAVEfmt ')); wav.set(new TextEncoder().encode('data'), 36);
  for (const [at, value] of [[4, samples + 36], [16, 16], [24, 8000], [28, 8000], [40, samples]]) view.setUint32(at, value, true);
  for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) view.setUint16(at, value, true);
  document.querySelector('audio').src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
</script>`;

test('Mute Site silences a site across tabs, navigation and a restart in real Chromium', { skip, timeout: 90000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-site-mute-'));
  const { base, close } = await serve({ handle(url, res) {
    res.setHeader('Content-Type', 'text/html');
    res.end(radioPage);
    return true;
  } });
  const port = new URL(base).port;
  const at = (host, path = '/') => `http://${host}:${port}${path}`;
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['media-tools.js', 'media-tools-sites.js']) await copyFile(join(extensionRoot, file), join(folder, file));
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer site mute fixture', version: '1.0', manifest_version: 3,
    permissions: ['activeTab', 'scripting', 'storage', 'tabs', 'contextMenus'], action: {},
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), `
    import { registerMediaTools } from './media-tools.js';
    chrome.action.onClicked.addListener(() => {});
    registerMediaTools({ runtime: chrome.runtime, tabs: chrome.tabs, storage: chrome.storage, scripting: chrome.scripting,
      contextMenus: { remove: chrome.contextMenus.remove, create: chrome.contextMenus.create,
        onClicked: { addListener(fn) { globalThis.menu = fn; } } } });
  `);
  async function launch() {
    context = await chromium.launchPersistentContext(join(folder, 'profile'), {
      channel: 'chromium', executablePath, headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP *.test 127.0.0.1'],
      viewport: { width: 760, height: 460 },
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
    const worker = context.serviceWorkers().find(item => item.url().includes(id)) || await context.waitForEvent('serviceworker');
    return { cdp, id, worker };
  }
  let { cdp, id, worker } = await launch();
  async function openPage(url) {
    const tab = await context.newPage();
    tab.setDefaultTimeout(5000);
    await tab.goto(url);
    return tab;
  }
  const tabIdOf = tab => worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, tab.url());
  const mutedStates = async (...tabs) => worker.evaluate(async ids =>
    Promise.all(ids.map(async id => (await chrome.tabs.get(id)).mutedInfo.muted)), await Promise.all(tabs.map(tabIdOf)));
  const expectMuted = async (tabs, expected) => {
    const deadline = Date.now() + 5000;
    let actual;
    while (Date.now() < deadline) {
      actual = await mutedStates(...tabs);
      if (JSON.stringify(actual) === JSON.stringify(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(actual, expected);
  };
  async function openPanel(tab) {
    await tab.bringToFront();
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const { targetId } = targetInfos.find(info => info.url === tab.url());
    await cdp.send('Extensions.triggerAction', { id, targetId });
    await worker.evaluate(async tabId => {
      const tab = await chrome.tabs.get(tabId);
      await globalThis.menu({ menuItemId: 'breezer-media-tools', pageUrl: tab.url, frameId: 0, srcUrl: '' }, tab);
    }, await tabIdOf(tab));
  }
  const panel = async (tab, selector, action = '') => worker.evaluate(async ([tabId, selector, action]) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, args: [selector, action], func: (selector, action) => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('html > div'));
      if (selector === ':focus') {
        const node = root.activeElement;
        return node && (node.getAttribute('aria-label') || node.textContent);
      }
      const node = root.querySelector(selector);
      if (action === 'click') node.click();
      return { text: node.textContent, pressed: node.getAttribute('aria-pressed'), keys: node.getAttribute('aria-keyshortcuts') };
    } });
    return result;
  }, [await tabIdOf(tab), selector, action]);
  const siteButton = 'article > div > button[aria-pressed]';

  const radio = await openPage(at('radio.test', '/a'));
  const second = await openPage(at('radio.test', '/b'));
  const other = await openPage(at('other.test'));
  await radio.waitForFunction(() => Number.isFinite(document.querySelector('audio').duration));
  await expectMuted([radio, second, other], [false, false, false]);

  // Keyboard order through the panel follows the visual order, skipping the
  // hidden picker and the video-only Float and automatic controls.
  await openPanel(radio);
  const order = [await panel(radio, ':focus')];
  for (let i = 0; i < 6; i++) {
    await radio.keyboard.press('Tab');
    order.push(await panel(radio, ':focus'));
  }
  assert.deepEqual(order, ['Close media controls', '−10 s', 'Play', '+10 s', 'Mute', 'Media volume', 'Mute site']);
  assert.equal((await panel(radio, 'section > div button')).keys, 'ArrowLeft');
  assert.equal((await panel(radio, 'section > div button:nth-child(3)')).keys, 'ArrowRight');
  assert.deepEqual(await panel(radio, siteButton), { text: 'Mute site', pressed: 'false', keys: null });

  // Activating the focused button with the keyboard mutes every radio.test tab.
  await radio.keyboard.press('Enter');
  await expectMuted([radio, second, other], [true, true, false]);
  assert.deepEqual(await panel(radio, siteButton), { text: 'Unmute site', pressed: 'true', keys: null });
  await captureScreenshot(radio, { path: join(evidenceDir(), 'media-tools-site-mute.png') });

  const later = await openPage(at('radio.test', '/later'));
  await other.goto(at('radio.test', '/moved'));
  await second.goto(at('other.test', '/left'));
  await expectMuted([later, other, second], [true, true, false]);

  // The sidebar's tab toggle unmutes one tab; it stays audible on the site.
  await worker.evaluate(async tabId => chrome.tabs.update(tabId, { muted: false }), await tabIdOf(later));
  await later.goto(at('radio.test', '/later/next'));
  await expectMuted([later], [false]);
  // A tab muted on its own keeps that mute when the site is unmuted.
  const own = await openPage(at('elsewhere.test'));
  await worker.evaluate(async tabId => chrome.tabs.update(tabId, { muted: true }), await tabIdOf(own));
  await own.goto(at('radio.test', '/own'));

  // Restart with the same disposable profile: the choice persists.
  await context.close();
  ({ cdp, id, worker } = await launch());
  assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('breezer.media.mutedSites'))),
    { 'breezer.media.mutedSites': ['radio.test'] });
  const reopened = await openPage(at('radio.test', '/after-restart'));
  const unrelated = await openPage(at('other.test', '/after-restart'));
  const userMuted = await openPage(at('radio.test', '/user'));
  await expectMuted([reopened, unrelated, userMuted], [true, false, true]);

  // Unmute from the panel after the restart; only this feature's mutes lift.
  await worker.evaluate(async tabId => {
    await chrome.tabs.update(tabId, { muted: false });
    await chrome.tabs.update(tabId, { muted: true });
  }, await tabIdOf(userMuted));
  await openPanel(reopened);
  assert.equal((await panel(reopened, siteButton)).text, 'Unmute site');
  await panel(reopened, siteButton, 'click');
  await expectMuted([reopened, unrelated, userMuted], [false, false, true]);
  assert.deepEqual(await worker.evaluate(async () => chrome.storage.local.get('breezer.media.mutedSites')), {});
  assert.equal((await panel(reopened, siteButton)).text, 'Mute site');
});
