import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { BrowserTools } from '../../features/ai/extension/browser-tools.js';
import { pageContext } from '../../features/ai/extension/page-context.js';
import { installBackground } from '../../features/ai/extension/background.js';
import { fakeChrome, panel, tick } from './browser-api-fixture.mjs';

const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
const within = (promise, label, milliseconds = 2000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} never settled`)), milliseconds); })]).finally(() => clearTimeout(timer));
};
const openPanel = async fake => {
  const worker = installBackground(fake.api);
  const port = panel();
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  return { worker, port };
};

test('panel init and reconnect cannot turn shared scripting access into Context Memory permission', async () => {
  const fake = fakeChrome();
  const { worker, port } = await openPanel(fake);
  port.onDisconnect.emit();
  const next = panel();
  fake.api.runtime.onConnect.emit(next);
  next.onMessage.emit({ type: 'init', windowId: 3 });
  await settle();
  assert.equal(worker.tools.grants.has(fake.tab.id), false);
  assert.equal(fake.calls.some(([name]) => name === 'grant-probe'), false);
  fake.api.action.onClicked.emit(fake.tab);
  assert.equal(worker.tools.grants.get(fake.tab.id), new URL(fake.tab.url).origin);
});

// R1: consent belongs to the page the chip showed, not whatever the tab loads next.
test('R1: Send refuses to share a tab that redirected away from the page the panel showed', async () => {
  const fake = fakeChrome();
  const { port, worker } = await openPanel(fake);
  // The tab redirected; the Send gesture granted the new origin.
  fake.setTab({ url: 'https://redirected.test/landing' });
  port.onMessage.emit({ type: 'chat', id: 'shown', provider: 'codex', model: 'auto', message: 'Read this', includeContext: true, tabId: 7, pageUrl: 'https://example.test/page' });
  await settle();
  assert.equal(fake.native.sent.some(message => message.type === 'chat' && message.id === 'shown'), false, 'nothing was shared');
  assert.match(port.sent.find(message => message.type === 'error' && message.id === 'shown')?.error || '', /page changed.*Send again/);
  assert.equal(worker.tools.grants.has(fake.tab.id), false);
  assert.equal(fake.calls.filter(call => call[0] === 'capture').length, 0);
});

test('same-origin navigation during the Send probe cannot leave an assistant grant', async () => {
  const fake = fakeChrome();
  const { worker, port } = await openPanel(fake);
  const execute = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async options => {
    const result = await execute(options);
    fake.setTab({ url: 'https://example.test/another-page' });
    return result;
  };
  port.onMessage.emit({ type: 'chat', id: 'redirect', provider: 'codex', model: 'auto', message: 'Read', includeContext: true, tabId: fake.tab.id, pageUrl: fake.tab.url });
  await settle();
  assert.match(port.sent.find(m => m.type === 'error' && m.id === 'redirect')?.error || '', /page changed/i);
  assert.equal(worker.tools.grants.has(fake.tab.id), false);
});

test('a redirect during capture does not authorize Context Memory on a failed Send', async () => {
  const fake = fakeChrome();
  const { worker, port } = await openPanel(fake);
  let grantedDuringCapture;
  fake.api.tabs.captureVisibleTab = async () => {
    grantedDuringCapture = worker.tools.grants.has(fake.tab.id);
    fake.setTab({ url: 'https://example.test/redirect' });
    return 'data:image/jpeg;base64,redirect';
  };
  port.onMessage.emit({ type: 'chat', id: 'capture', provider: 'codex', model: 'auto', message: 'Read', includeContext: true, tabId: fake.tab.id, pageUrl: fake.tab.url });
  await settle();
  assert.match(port.sent.find(m => m.type === 'error' && m.id === 'capture')?.error || '', /page changed/i);
  assert.equal(grantedDuringCapture, false);
  assert.equal(worker.tools.grants.has(fake.tab.id), false);
});

test('a redirect during debugger attachment blocks initial injection and capture', async () => {
  const fake = fakeChrome();
  const tools = new BrowserTools(fake.api);
  const selected = { ...fake.tab };
  const attach = fake.api.debugger.attach;
  fake.api.debugger.attach = async target => {
    await attach(target);
    fake.setTab({ url: 'https://example.test/replacement' });
  };
  try {
    await assert.rejects(async () => {
      const session = await tools.start('redirect', selected, undefined, undefined, selected);
      await tools.snapshot(selected, session, true, undefined, undefined, selected);
    }, /page changed/i);
    assert.equal(fake.calls.some(([type,, operation]) => type === 'script' && operation === 'snapshot'), false);
    assert.equal(tools.grants.size, 0);
    assert.equal(tools.session, null);
  } finally { await tools.stop(); }
});

test('R1: Send still shares the page the panel showed, ignoring only its fragment', async () => {
  const fake = fakeChrome();
  const { port } = await openPanel(fake);
  fake.setTab({ url: 'https://example.test/page#section' });
  port.onMessage.emit({ type: 'chat', id: 'same', provider: 'codex', model: 'auto', message: 'Read this', includeContext: true, tabId: 7, pageUrl: 'https://example.test/page' });
  await settle();
  assert.equal(fake.native.sent.find(message => message.type === 'chat' && message.id === 'same')?.context.url, 'https://example.test/page#section');
});

test('R1: a read-only refresh cannot use a later grant for a different origin in the same tab', async () => {
  const fake = fakeChrome();
  const { worker, port } = await openPanel(fake);
  // Send with the page identity the chip shows.
  port.onMessage.emit({ type: 'chat', id: 'read', provider: 'codex', model: 'auto', message: 'Read', includeContext: true, tabId: 7, pageUrl: fake.tab.url });
  await settle();
  assert.ok(fake.native.sent.some(message => message.type === 'chat' && message.id === 'read'));
  // The same tab moves to another origin and the user grants it (for example with Cmd+K).
  fake.setTab({ url: 'https://other-origin.test/private' });
  worker.tools.authorize(fake.tab);
  await new Promise(resolve => setTimeout(resolve, 600));
  const captures = fake.calls.filter(call => call[0] === 'capture').length;
  fake.native.onMessage.emit({ type: 'tool', id: 'read', requestId: 'later', name: 'browser_snapshot', args: {} });
  await settle();
  for (let i = 0; i < 50 && !fake.native.sent.some(message => message.requestId === 'later'); i++) await new Promise(resolve => setTimeout(resolve, 20));
  const response = fake.native.sent.find(message => message.requestId === 'later');
  assert.equal(response.result, undefined, 'the new origin is not shared');
  assert.match(response.error, /page changed/);
  assert.equal(fake.calls.filter(call => call[0] === 'capture').length, captures);
});

// R2: captureVisibleTab reads the window's active tab, whichever it is.
test('R2: a tab switch during visible-tab capture discards the screenshot', async () => {
  const fake = fakeChrome();
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  fake.api.tabs.captureVisibleTab = async () => {
    // The user switches away and back while Chrome is capturing.
    fake.api.tabs.onActivated.emit({ tabId: 8, windowId: 3 });
    fake.api.tabs.onActivated.emit({ tabId: 7, windowId: 3 });
    return 'data:image/jpeg;base64,othertab';
  };
  const context = await tools.snapshot(fake.tab);
  assert.equal(context.screenshot, undefined);
  assert.equal(context.text, 'Visible content', 'the per-tab text is still shared');
});

test('R2: an activation that only shows in lastAccessed also discards the screenshot', async () => {
  const fake = fakeChrome();
  fake.setTab({ lastAccessed: 1000 });
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  fake.api.tabs.captureVisibleTab = async () => { fake.setTab({ lastAccessed: 2000 }); return 'data:image/jpeg;base64,othertab'; };
  assert.equal((await tools.snapshot(fake.tab)).screenshot, undefined);
  // Without a switch the screenshot is kept.
  const steady = fakeChrome();
  steady.setTab({ lastAccessed: 1000 });
  const steadyTools = new BrowserTools(steady.api);
  steadyTools.authorize(steady.tab);
  assert.equal((await steadyTools.snapshot(steady.tab)).screenshot, 'data:image/jpeg;base64,test');
});

// R3: coordinates resolved in one document must not be dispatched into the next.
test('R3: a click stops when a navigation commits between target resolution and dispatch', async () => {
  const fake = fakeChrome();
  let loaderId = 'first-document';
  const send = fake.api.debugger.sendCommand;
  let resolves = 0;
  fake.api.debugger.sendCommand = async (target, method, args) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId, url: fake.tab.url } } };
    const result = await send(target, method, args);
    if (method === 'Runtime.callFunctionOn' && args.arguments[0].value === 'resolve' && ++resolves === 2) loaderId = 'second-document';
    return result;
  };
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  const session = await tools.start('click', fake.tab);
  try {
    await assert.rejects(tools.execute(session, 'browser_click', { elementId: 'target' }), /page changed.*new snapshot/i);
    const inputs = fake.calls.filter(call => call[0] === 'input').map(call => call[3].type);
    assert.deepEqual(inputs, ['mouseMoved'], 'no press or release reaches the new document');
  } finally { await tools.stop(); }
});

test('R3: coordinate mouse input stops when the document changes after resolution', async () => {
  const fake = fakeChrome();
  let loaderId = 'first-document';
  const send = fake.api.debugger.sendCommand;
  fake.api.debugger.sendCommand = async (target, method, args) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId, url: fake.tab.url } } };
    const result = await send(target, method, args);
    if (method === 'Runtime.callFunctionOn' && args.arguments[0].value === 'pointer') loaderId = 'second-document';
    return result;
  };
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  const session = await tools.start('mouse', fake.tab);
  try {
    await assert.rejects(tools.execute(session, 'browser_mouse', { action: 'click', x: 300, y: 240 }), /page changed/i);
    assert.equal(fake.calls.filter(call => call[0] === 'input').length, 0);
  } finally { await tools.stop(); }
});

for (const [label, name, args, trigger] of [
  ['a key press', 'browser_key', { key: 'Enter' }, 'check-focus'],
  ['a scroll', 'browser_scroll', { direction: 'down' }, 'pointer'],
]) {
  test(`R3: ${label} stops when the document changes before dispatch`, async () => {
    const fake = fakeChrome();
    let loaderId = 'first-document';
    const send = fake.api.debugger.sendCommand;
    fake.api.debugger.sendCommand = async (target, method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId, url: fake.tab.url } } };
      const result = await send(target, method, params);
      if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === trigger) loaderId = 'second-document';
      return result;
    };
    const tools = new BrowserTools(fake.api);
    tools.authorize(fake.tab);
    const session = await tools.start('input', fake.tab);
    try {
      await assert.rejects(tools.execute(session, name, args), /page changed/i);
      // Releasing a held key on stop is allowed; nothing is pressed or scrolled in the new document.
      assert.equal(fake.calls.filter(call => call[0] === 'input' && ['keyDown', 'mouseWheel'].includes(call[3]?.type)).length, 0);
    } finally { await tools.stop(); }
  });
}

test('R3: input stops when Chrome reports a new document after the last document check', async () => {
  const fake = fakeChrome();
  const tools = new BrowserTools(fake.api);
  const execute = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async options => options.args?.[0] === 'scroll-point' ? [{ result: { x: 120, y: 120 } }] : execute(options);
  const send = fake.api.debugger.sendCommand;
  fake.api.debugger.sendCommand = async (target, method, params) => {
    const result = await send(target, method, params);
    // The exact-point recheck runs last; the page navigates right after it.
    if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'scroll-point' && params.arguments[1].value.x !== undefined) {
      tools.debuggerEvent({ tabId: fake.tab.id }, 'Runtime.executionContextsCleared', {});
    }
    return result;
  };
  tools.authorize(fake.tab);
  const session = await tools.start('late-navigation', fake.tab);
  try {
    await assert.rejects(tools.execute(session, 'browser_scroll', { direction: 'down' }), /page changed/i);
    assert.equal(fake.calls.filter(call => call[0] === 'input' && call[3]?.type === 'mouseWheel').length, 0);
  } finally { await tools.stop(); }
});

test('R3: a navigation reported while the last frame-tree read is in flight stops the input', async () => {
  const fake = fakeChrome();
  const tools = new BrowserTools(fake.api);
  let armed = false, fired = false;
  const send = fake.api.debugger.sendCommand;
  fake.api.debugger.sendCommand = async (target, method, params) => {
    // Chrome still answers with the old loader, but reports the navigation meanwhile.
    if (method === 'Page.getFrameTree' && armed && !fired) {
      fired = true;
      const result = await send(target, method, params);
      tools.debuggerEvent({ tabId: fake.tab.id }, 'Runtime.executionContextsCleared', {});
      return result;
    }
    const result = await send(target, method, params);
    if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'control-check') armed = true;
    return result;
  };
  tools.authorize(fake.tab);
  const session = await tools.start('in-flight', fake.tab);
  try {
    armed = false;
    await assert.rejects(tools.execute(session, 'browser_key', { key: 'Enter' }), /page changed/i);
    assert.ok(fired);
    assert.equal(fake.calls.filter(call => call[0] === 'input' && call[3]?.type === 'keyDown').length, 0);
  } finally { await tools.stop(); }
});

test('R6: a frame that moves under the scroll point before dispatch stops the scroll', () => {
  const frame = element({ tagName: 'IFRAME', matches: selector => selector.includes('iframe') });
  const page = element({ tagName: 'DIV' });
  const { world } = pageWorld();
  world.document.elementFromPoint = () => page;
  const point = invoke(world, 'scroll-point');
  world.document.elementFromPoint = () => frame;
  assert.throws(() => invoke(world, 'scroll-point', point), /Embedded content/);
});

// R7: a rejected tabs.update used to leave session.ready pending forever.
test('R7: a rejected navigation settles readiness so later tools run', async () => {
  const fake = fakeChrome();
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  const session = await tools.start('navigate', fake.tab);
  try {
    fake.api.tabs.update = async () => { throw new Error('Navigation was rejected by Chrome.'); };
    await assert.rejects(tools.execute(session, 'browser_navigate', { url: 'https://example.test/next' }), /Navigation was rejected/);
    assert.equal(session.stopped, false);
    assert.equal(session.ready, null);
    const context = await within(tools.execute(session, 'browser_snapshot'), 'the next snapshot');
    assert.equal(context.url, fake.tab.url);
  } finally { await tools.stop(); }
});

// R4 and R6 run the shipped isolated-world function against a small DOM double.
function pageWorld({ fields = [], hit = null, rafs } = {}) {
  const appended = [];
  const node = () => ({ style: {}, dataset: {}, isConnected: false, attachShadow: () => ({ append() {} }), remove() { this.isConnected = false; } });
  return {
    appended,
    world: vm.createContext({
      location: new URL('https://example.test/page'), crypto: { randomUUID: (() => { let n = 0; return () => String(++n); })() },
      innerWidth: 1000, innerHeight: 700, NodeFilter: { SHOW_TEXT: 4 },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      requestAnimationFrame: fn => { rafs?.push(fn); fn(); },
      setTimeout, clearTimeout, WeakRef,
      document: {
        title: 'Page', body: {}, documentElement: { append: value => { value.isConnected = true; appended.push(value); } },
        createElement: node, querySelectorAll: () => fields,
        createTreeWalker: () => ({ nextNode: () => false }), elementFromPoint: () => hit(),
      },
    }),
  };
}
const invoke = (world, operation, args = {}) => vm.runInContext(`(${pageContext.toString()})(${JSON.stringify(operation)},${JSON.stringify(args)})`, world);
const element = ({ tagName = 'INPUT', attributes = {}, inTopLayer = false, matches = () => false, contains = () => false } = {}) => ({
  id: '', tagName, isConnected: true, labels: [], innerText: '',
  matches, getAttribute: key => attributes[key] ?? null,
  closest: selector => (/dialog|popover|fullscreen/.test(selector) && inTopLayer ? {} : null), contains,
  getBoundingClientRect: () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 110, width: 200, height: 100 }),
});
const otpField = inTopLayer => element({ attributes: { autocomplete: 'one-time-code' }, inTopLayer, matches: selector => selector.includes('one-time-code') || selector.includes('input') });

test('R4: a protected field inside a modal dialog or popover withholds the screenshot', async () => {
  const { world, appended } = pageWorld({ fields: [otpField(true)] });
  assert.deepEqual({ ...await invoke(world, 'screenshot-mask') }, { ok: false, reason: 'top-layer' });
  assert.equal(appended.length, 0, 'no mask is drawn under the dialog');
  const ordinary = pageWorld({ fields: [otpField(false)] });
  assert.equal((await invoke(ordinary.world, 'screenshot-mask')).ok, true);
  assert.equal(ordinary.appended.length, 1, 'ordinary fields keep the existing mask');
});

test('R4: without a confirmed mask the snapshot sends text only', async () => {
  for (const control of [false, true]) {
    const fake = fakeChrome();
    const execute = fake.api.scripting.executeScript;
    fake.api.scripting.executeScript = async options => options.args?.[0] === 'screenshot-mask' ? [{ result: { ok: false, reason: 'top-layer' } }] : execute(options);
    const tools = new BrowserTools(fake.api);
    tools.authorize(fake.tab);
    const session = control ? await tools.start('mask', fake.tab) : null;
    try {
      const context = await tools.snapshot(fake.tab, session);
      assert.equal(context.screenshot, undefined);
      assert.equal(context.text, 'Visible content');
      assert.equal(fake.calls.some(call => call[0] === 'capture' || call[2] === 'Page.captureScreenshot'), false);
      assert.ok(fake.calls.some(call => call[2] === 'screenshot-mask-stop'));
    } finally { await tools.stop(); }
  }
});

test('R4: a field that enters the top layer after masking fails the post-capture check', async () => {
  const field = otpField(false);
  const { world, appended } = pageWorld({ fields: [field] });
  assert.equal((await invoke(world, 'screenshot-mask')).ok, true);
  assert.equal(invoke(world, 'screenshot-mask-check').ok, true, 'an unchanged page keeps its screenshot');
  appended[0].isConnected = false;
  assert.equal(invoke(world, 'screenshot-mask-check').ok, false, 'a mask the page removed during capture covers nothing');
  appended[0].isConnected = true;
  field.closest = selector => (/dialog|popover|fullscreen/.test(selector) ? {} : null);
  assert.equal(invoke(world, 'screenshot-mask-check').ok, false);
});

test('R4: a failed post-capture mask check drops the screenshot', async () => {
  const fake = fakeChrome();
  const execute = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async options => options.args?.[0] === 'screenshot-mask-check' ? [{ result: { ok: false } }] : execute(options);
  const tools = new BrowserTools(fake.api);
  tools.authorize(fake.tab);
  try {
    const context = await tools.snapshot(fake.tab);
    assert.equal(context.screenshot, undefined);
    assert.equal(context.text, 'Visible content');
  } finally { await tools.stop(); }
});

test('R6: focusable embedded frames are never snapshot targets', () => {
  const frames = ['IFRAME', 'FRAME', 'OBJECT', 'EMBED'].map(tagName => element({ tagName, attributes: { tabindex: '0' }, matches: selector => selector.includes(tagName.toLowerCase()) }));
  const button = element({ tagName: 'BUTTON', matches: selector => selector.includes('button') });
  const { world } = pageWorld({ fields: [...frames, button] });
  const snapshot = invoke(world, 'snapshot');
  assert.deepEqual([...snapshot.elements.map(item => item.tag)], ['button']);
});

test('R6: scrolling never targets an embedded frame under the default point', () => {
  const frame = element({ tagName: 'IFRAME', matches: selector => selector.includes('iframe') });
  const page = element({ tagName: 'DIV' });
  const { world } = pageWorld();
  world.document.elementFromPoint = (x, y) => (x === 120 && y === 120 ? frame : page);
  const point = invoke(world, 'scroll-point');
  assert.notDeepEqual(point, { x: 120, y: 120 });
  world.document.elementFromPoint = () => frame;
  assert.throws(() => invoke(world, 'scroll-point'), /Embedded content/);
});

test('R6: a click that would land on an embedded frame is refused at dispatch time', () => {
  const frame = element({ tagName: 'IFRAME', matches: selector => selector.includes('iframe') });
  const wrapper = element({ tagName: 'DIV', attributes: { role: 'button' }, matches: selector => selector.includes('[role="button"]'), contains: other => other === frame });
  let target = wrapper;
  const { world } = pageWorld({ fields: [wrapper], hit: () => target });
  const snapshot = invoke(world, 'snapshot');
  assert.equal(invoke(world, 'resolve', { elementId: snapshot.elements[0].id }).x, 110);
  target = frame;
  assert.throws(() => invoke(world, 'resolve', { elementId: snapshot.elements[0].id }), /embedded frame/);
});
