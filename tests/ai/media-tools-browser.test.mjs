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
  await copyFile(join(extensionRoot, 'media-tools.js'), join(folder, 'media-tools.js'));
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
