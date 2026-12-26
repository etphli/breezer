import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenshot, chromium, evidenceDir, extensionRoot, launch, serve, skip } from './browser-test-utils.mjs';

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
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder, '--enable-unsafe-extension-debugging'],
    viewport: { width: 850, height: 520 },
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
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
  // A focused control that becomes unusable keeps focus in the panel.
  await inspect('section > div button:nth-child(3)', 'focus');
  await page.evaluate(() => {
    const audio = document.querySelector('audio');
    audio.removeAttribute('src');
    audio.load();
  });
  await page.waitForFunction(() => !Number.isFinite(document.querySelector('audio').duration));
  assert.ok((await inspect('section > div button:nth-child(3)')).disabled);
  assert.ok((await inspect('section > div button:nth-child(2)')).focused, 'disabled skip moves focus to Play');
  await page.evaluate(() => document.querySelector('audio').remove());
  assert.match((await inspect('section')).text, /Player removed/);
  assert.ok((await inspect(picker)).focused, 'a removed player moves focus to the player picker');
  await captureScreenshot(page, { path: join(evidenceDir(), 'media-tools-removed-player-focus.png') });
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
  // Each player has its own Float. Choosing it for another player moves the
  // floating window there without pausing either player.
  const pipButton = '[title="Picture-in-picture"]';
  const playing = () => page.evaluate(() => [...document.querySelectorAll('video')].map(item => !item.paused));
  const before = await playing();
  await inspect(picker, 1);
  assert.deepEqual(await inspect(pipButton).then(({ disabled, text }) => [disabled, text]), [false, 'Float']);
  await inspect(pipButton, 'click');
  await page.waitForFunction(() => document.pictureInPictureElement === document.querySelectorAll('video')[1]);
  await badge(true);
  assert.equal((await inspect(pipButton)).text, 'Return');
  assert.deepEqual(await playing(), before);
  await inspect(picker, 0);
  assert.equal((await inspect(pipButton)).text, 'Float');
  await inspect(pipButton, 'click');
  await floating(true);
  await badge(true);
  assert.deepEqual(await playing(), before);
  assert.equal((await inspect(pipButton)).text, 'Return');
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
  // Keep the restart profile separate from the unpacked extension.
  const profile = await mkdtemp(join(tmpdir(), 'breezer-mute-profile-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder,
        '--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP *.test 127.0.0.1'],
      viewport: { width: 760, height: 460 },
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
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

// An audible synthetic video: a canvas track plus an oscillator, started from
// the page so no network media is needed.
const cinemaPage = `<!doctype html><title>Cinema</title><input aria-label="Notes"><video width="320" height="180"></video>
  <div style="height:3000px"></div><script>
  const video = document.querySelector('video');
  const canvas = document.createElement('canvas');
  const stream = canvas.captureStream();
  setInterval(() => canvas.getContext('2d').fillRect(0, 0, 300, Math.random() * 150), 50);
  const audio = new AudioContext(), tone = audio.createOscillator(), gain = audio.createGain(), out = audio.createMediaStreamDestination();
  gain.gain.value = 0.01;
  tone.connect(gain).connect(out);
  tone.start();
  stream.addTrack(out.stream.getAudioTracks()[0]);
  video.srcObject = stream;
</script>`;

test('approved sites float on every visit, keep playing when dismissed and return focus to the source', { skip, timeout: 90000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-autopip-'));
  const { base, close } = await serve({ handle(url, res) {
    res.setHeader('Content-Type', 'text/html');
    res.end(cinemaPage);
    return true;
  } });
  const port = new URL(base).port;
  const at = (host, path = '/') => `http://${host}:${port}${path}`;
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['media-tools.js', 'media-tools-sites.js', 'media-tools-autopip.js']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  // Headless Chrome leaves a real permission prompt unanswered. The fixture
  // holds the site's access so Chrome can inject the registered script, and
  // its permissions object stands in for the user's grant and withdrawal.
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer automatic float fixture', version: '1.0', manifest_version: 3,
    permissions: ['scripting', 'storage', 'tabs', 'contextMenus'], host_permissions: ['http://video.test/*'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), `
    import { registerMediaTools } from './media-tools.js';
    globalThis.menuState = {};
    globalThis.requested = [];
    globalThis.allow = true;
    const api = { runtime: chrome.runtime, tabs: chrome.tabs, storage: chrome.storage, scripting: chrome.scripting,
      windows: chrome.windows,
      permissions: {
        granted: new Set(),
        async contains({ origins }) { return origins.every(origin => this.granted.has(origin)); },
        async request({ origins }) {
          requested.push(origins);
          if (globalThis.hold) await new Promise(resolve => { globalThis.completePrompt = resolve; });
          if (allow) origins.forEach(origin => this.granted.add(origin));
          return allow;
        },
        onRemoved: { addListener(fn) { globalThis.revoke = origin => { permissions.granted.delete(origin); fn({ origins: [origin] }); }; } },
      },
      contextMenus: { remove: chrome.contextMenus.remove, create: chrome.contextMenus.create,
        update(id, value, done) { menuState[id] = { ...menuState[id], ...value }; chrome.contextMenus.update(id, value, done); },
        onClicked: { addListener(fn) { globalThis.menu = fn; } } } };
    const permissions = globalThis.permissions = api.permissions;
    registerMediaTools(api);
  `);
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder,
      '--host-resolver-rules=MAP *.test 127.0.0.1', '--autoplay-policy=no-user-gesture-required'],
    viewport: { width: 760, height: 460 },
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const start = async () => {
    await page.evaluate(() => video.play());
    await page.waitForFunction(() => video.videoWidth && !video.paused && video.readyState >= 2);
  };
  await page.goto(at('video.test'));
  await start();
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  const allowHost = () => worker.evaluate(() => { permissions.granted.add('http://video.test/*'); });
  const click = (menuItemId, checked) => worker.evaluate(async ([tabId, menuItemId, checked]) => {
    const tab = await chrome.tabs.get(tabId);
    await globalThis.menu({ menuItemId, checked, wasChecked: !checked, pageUrl: tab.url, frameId: 0 }, tab);
  }, [tabId, menuItemId, checked]);
  const transition = hidden => worker.evaluate(async ([tabId, hidden]) => {
    await chrome.scripting.executeScript({ target: { tabId }, args: [hidden], func: hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    } });
  }, [tabId, hidden]);
  const floating = state => page.waitForFunction(state => (document.pictureInPictureElement === video) === state, state);
  const badge = expected => worker.evaluate(async ([tabId, expected]) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const saved = (await chrome.storage.session.get('breezer.media.pip'))['breezer.media.pip'];
      if (Boolean(saved?.[tabId]) === expected) return true;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return false;
  }, [tabId, expected]).then(ok => assert.ok(ok, 'PiP signal ' + expected));
  const registered = () => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map(item => item.matches));
  const stored = () => worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort());
  const menuChecked = () => worker.evaluate(() => globalThis.menuState['breezer-media-autopip']?.checked);
  const until = async (read, expected) => {
    const deadline = Date.now() + 4000;
    let actual;
    while (Date.now() < deadline) {
      actual = await read();
      if (JSON.stringify(actual) === JSON.stringify(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(actual, expected);
  };

  // Before approval nothing runs in the background, even with media playing.
  assert.deepEqual(await registered(), []);
  await transition(true);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.pictureInPictureElement), null);
  await transition(false);

  // A declined request records nothing.
  await worker.evaluate(() => { globalThis.allow = false; });
  await click('breezer-media-autopip', true);
  assert.deepEqual(await worker.evaluate(() => globalThis.requested), [['http://video.test/*']]);
  assert.deepEqual(await stored(), []);
  assert.deepEqual(await registered(), []);
  assert.equal(await menuChecked(), false);

  // A same-URL reload while the prompt is pending replaces the approved document.
  await worker.evaluate(() => { globalThis.allow = true; globalThis.hold = true; });
  const interrupted = click('breezer-media-autopip', true);
  await until(() => worker.evaluate(() => !!globalThis.completePrompt), true);
  await page.reload();
  await start();
  await worker.evaluate(() => { globalThis.hold = false; globalThis.completePrompt(); });
  await interrupted;
  assert.deepEqual(await stored(), []);
  assert.deepEqual(await registered(), []);

  // Approval asks for this one site only, then floats on tab switches without
  // moving keyboard focus.
  // A grant made for another reason does not start anything by itself.
  await worker.evaluate(() => { globalThis.allow = true; });
  await allowHost();
  await page.waitForTimeout(300);
  assert.deepEqual(await registered(), []);
  await click('breezer-media-autopip', true);
  assert.deepEqual(await stored(), ['breezer.media.autoPip:http://video.test']);
  assert.deepEqual(await registered(), [['http://video.test/*']]);
  await until(menuChecked, true);
  await page.focus('input');
  await transition(true);
  await floating(true);
  await badge(true);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
  await transition(false);
  await floating(false);
  await badge(false);
  assert.equal(await page.evaluate(() => !video.paused), true);

  // The registered script returns after a reload without opening any panel.
  await page.reload();
  await start();
  await page.waitForFunction(() => true);
  await until(async () => (await worker.evaluate(async tabId => (await chrome.scripting.executeScript({
    target: { tabId }, func: () => Boolean(globalThis.breezerAutoPip) }))[0].result, tabId)), true);
  await page.focus('input');
  await transition(true);
  await floating(true);
  await badge(true);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');

  // Closing the floating window pauses the video in Chrome; either order of
  // Chrome's pause and leave events keeps it playing.
  await page.evaluate(async () => { video.pause(); await document.exitPictureInPicture(); });
  await page.waitForFunction(() => !video.paused);
  await badge(false);
  await transition(false);
  await transition(true);
  await floating(true);
  await page.evaluate(async () => { await document.exitPictureInPicture(); video.pause(); });
  await page.waitForFunction(() => !video.paused);
  // A pause the user made before closing is kept.
  await transition(false);
  await transition(true);
  await floating(true);
  await page.evaluate(() => video.pause());
  await page.waitForTimeout(700);
  await page.evaluate(() => document.exitPictureInPicture());
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => video.paused), true);
  await transition(false);

  // Muted videos stay in the page.
  await page.evaluate(() => { video.muted = true; return video.play(); });
  await transition(true);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.pictureInPictureElement), null);
  await transition(false);
  await page.evaluate(() => { video.muted = false; });

  // Media controls show the approval and own floating while open.
  const open = () => worker.evaluate(async tabId => {
    const tab = await chrome.tabs.get(tabId);
    await globalThis.menu({ menuItemId: 'breezer-media-tools', pageUrl: tab.url, frameId: 0, srcUrl: '' }, tab);
  }, tabId);
  const inspect = (selector, action = '') => worker.evaluate(async ([tabId, selector, action]) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, args: [selector, action], func: (selector, action) => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('html > div'));
      const node = root.querySelector(selector);
      if (action === 'click') node.click();
      return { checked: node.checked, text: node.textContent, value: node.getAttribute('aria-valuetext') };
    } });
    return result;
  }, [tabId, selector, action]);
  await page.focus('input');
  await open();
  assert.equal((await inspect('[type=checkbox]')).checked, true);
  assert.match((await inspect('label + small')).text, /every visit to video\.test/);
  assert.match((await inspect('[type=range]')).value, /^\d+%$/);
  await transition(true);
  await floating(true);
  await badge(true);
  await transition(false);
  await floating(false);

  // Source focus return: float from the panel, lose focus and scroll away,
  // then come back through the floating window.
  await inspect('[title="Picture-in-picture"]', 'click');
  await floating(true);
  assert.match((await inspect('p[role=status]:not(:empty)')).text, /Floating/);
  await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 2000); });
  assert.equal(await page.evaluate(() => video.getBoundingClientRect().bottom < 0), true);
  await page.evaluate(() => document.exitPictureInPicture());
  await page.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
  assert.equal(await page.evaluate(() => {
    const rect = video.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  }), true);
  assert.match((await inspect('p[role=status]:not(:empty)')).text, /Back on the page/);
  // Dismissal from the panel's float keeps playing too.
  await inspect('[title="Picture-in-picture"]', 'click');
  await floating(true);
  await page.evaluate(async () => { video.pause(); await document.exitPictureInPicture(); });
  await page.waitForFunction(() => !video.paused);
  await captureScreenshot(page, { path: join(evidenceDir(), 'media-tools-autopip.png') });

  // Turning it off in the panel withdraws the approval and the background script.
  await inspect('[type=checkbox]', 'click');
  await until(stored, []);
  await until(registered, []);
  await until(menuChecked, false);
  await inspect('header button', 'click');
  await page.reload();
  await start();
  await transition(true);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.pictureInPictureElement), null);
  await transition(false);

  // A host grant removed elsewhere also ends the approval, and a later grant
  // for another tool does not bring it back.
  await click('breezer-media-autopip', true);
  await until(registered, [['http://video.test/*']]);
  await worker.evaluate(() => globalThis.revoke('http://video.test/*'));
  await until(registered, []);
  await until(stored, []);
  await allowHost();
  await page.waitForTimeout(300);
  assert.deepEqual(await registered(), []);

  // Unchecking in the page menu turns it off.
  await click('breezer-media-autopip', true);
  await until(registered, [['http://video.test/*']]);
  await click('breezer-media-autopip', false);
  await until(registered, []);
  await until(stored, []);
});

async function autoPipFixture(t) {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://video.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('https://video.test/');
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'auto-pip-test' });
  async function run(expression) {
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      contextId: executionContextId, expression, returnByValue: true, awaitPromise: true,
    });
    assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
    return result.value;
  }

  // Control the ordering of Chrome's close and pause events in the same world
  // as the content script. Keep only the floating ID in the fixture.
  await run(`
    let clock = 1000;
    let floatingId = '';
    const reports = [];
    const chrome = {
      runtime: { async sendMessage({ active }) { reports.push(active); } },
      storage: { local: { async get(key) { return { [key]: true }; }, onChanged: { addListener() {} } } },
    };
    Object.defineProperties(document, {
      hidden: { value: true },
      pictureInPictureEnabled: { value: true },
      pictureInPictureElement: { get: () => document.getElementById(floatingId) },
    });
    performance.now = () => clock;
    const proto = HTMLVideoElement.prototype;
    Object.defineProperties(proto, {
      paused: { get() { return this.dataset.paused === 'true'; } },
      readyState: { get: () => 4 },
      videoWidth: { get: () => 720 },
      requestPictureInPicture: { value: async function () { floatingId = this.id; } },
      play: { value: async function () { delete this.dataset.paused; } },
    });
    function player(id, siblings = 0) {
      const section = document.createElement('section');
      section.innerHTML = '<video id="' + id + '"></video>' + '<article><p>Related clip</p></article>'.repeat(siblings);
      document.body.append(section);
      return section.firstChild;
    }
    async function enter() {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      return floatingId;
    }
    function close(id) {
      floatingId = '';
      document.getElementById(id).dispatchEvent(new Event('leavepictureinpicture'));
    }
    function pause(id) {
      const video = document.getElementById(id);
      video.dataset.paused = 'true';
      video.dispatchEvent(new Event('pause'));
      return video.paused;
    }
    void 0;
  `);
  await run(await readFile(join(extensionRoot, 'media-tools-autopip.js'), 'utf8'));
  return { cdp, run };
}

test('automatic PiP releases a removed player and its surrounding DOM', { skip }, async t => {
  const { cdp, run } = await autoPipFixture(t);
  const counters = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Memory.getDOMCounters')).nodes;
  };
  const empty = await counters();
  await run('const removed = new WeakRef(player("clip", 1000)); void 0');
  assert.equal(await run('enter()'), 'clip');
  await run('close("clip"); document.getElementById("clip").parentElement.remove(); clock += 750');
  const after = await counters();
  t.diagnostic(`DOM nodes after GC: empty ${empty}, after detaching player ${after}`);
  assert.deepEqual(await run('reports'), [true, false]);
  assert.equal(await run('Boolean(removed.deref())'), false, 'the isolated world can collect the detached video wrapper');
  assert.ok(after <= empty + 10, 'the detached section and its siblings can also be collected');
});

test('automatic PiP resumes only the pending close and keeps earlier pauses', { skip }, async t => {
  const { cdp, run } = await autoPipFixture(t);
  await run('player("first"); void 0');
  assert.equal(await run('enter()'), 'first');
  await run('close("first")');
  await cdp.send('HeapProfiler.collectGarbage');
  assert.equal(await run('pause("first")'), false, 'the first pause after closing resumes an attached video');
  assert.equal(await run('pause("first")'), true, 'the next pause stays paused');

  await run('document.getElementById("first").play()');
  assert.equal(await run('enter()'), 'first');
  await run('close("first")');
  assert.equal(await run('enter()'), 'first');
  assert.equal(await run('pause("first")'), true, 'rapid re-entry cancels the previous close');
  await run('clock += 500; close("first")');
  assert.equal(await run('document.getElementById("first").paused'), true, 'closing keeps a video paused earlier');

  await run('document.getElementById("first").play()');
  assert.equal(await run('enter()'), 'first');
  await run('close("first"); document.getElementById("first").muted = true; player("second"); void 0');
  assert.equal(await run('enter()'), 'second');
  assert.equal(await run('pause("second")'), true, 'a pending close cannot resume another video');
  assert.equal(await run('pause("first")'), false, 'the pending pause still resumes its own video');
  await run('close("second")');
  assert.equal(await run('document.getElementById("second").paused'), false, 'a pause immediately before closing resumes too');

  await run('document.getElementById("first").muted = false');
  assert.equal(await run('enter()'), 'first');
  await run('close("first"); document.getElementById("first").muted = true');
  assert.equal(await run('enter()'), 'second');
  await run('close("second")');
  assert.equal(await run('pause("first")'), false, 'a second close preserves the first video’s resume window');
  assert.equal(await run('pause("second")'), false, 'each close resumes its own video');

  assert.equal(await run('enter()'), 'second');
  await run('close("second"); clock += 500');
  assert.equal(await run('pause("second")'), true, 'a pause beyond the resume window stays paused');
});
