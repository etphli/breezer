import { pageContext } from './page-context.js';

export const isWebURL = value => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } };
export const CONTROL_WORLD = 'breezer-ai';
export const CONTROL_ENABLED_KEY = 'breezerBrowserControlEnabled';
export const CONTROL_DISABLED = 'Browser control is disabled for this profile.';
export const STOP_BINDING = '__breezerAIStop';
const pageOperations = new Set(['snapshot', 'bind-editor', 'editor-focus', 'resolve', 'resolve-point', 'pointer', 'check-focus', 'select-content', 'control-check', 'overlay-start', 'overlay-stop', 'screenshot-mask', 'screenshot-mask-stop', 'screenshot-mask-check', 'scroll-point']);
const keyCodes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
export const keyParams = key => {
  if (key === 'Space') return { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
  if (typeof key === 'string' && /^[a-z0-9]$/.test(key)) {
    const virtualKey = key.toUpperCase().charCodeAt(0);
    return { key, code: /[a-z]/.test(key) ? `Key${key.toUpperCase()}` : `Digit${key}`, windowsVirtualKeyCode: virtualKey };
  }
  if (Object.hasOwn(keyCodes, key)) return { key, code: key, windowsVirtualKeyCode: keyCodes[key] };
  throw new Error('This keyboard key is not allowed.');
};
const maxHoldMs = 5000;
const mouseButtons = { left: 1, right: 2, middle: 4 };

const bounded = async (promise, milliseconds = 750) => {
  let timeout;
  try { await Promise.race([promise.catch(() => {}), new Promise(resolve => { timeout = setTimeout(resolve, milliseconds); })]); }
  finally { clearTimeout(timeout); }
};

// Only this shipped function runs in the named world. Model output supplies data.
const overlayBootstrap = id => `(() => {
  if (self !== top || !['http:', 'https:'].includes(location.protocol) || typeof globalThis.__breezerAIStop !== 'function') return;
  const install = () => {
    if (!document.documentElement) return false;
    globalThis.__breezerAIStop(JSON.stringify({sessionId:${JSON.stringify(id)},kind:'ready'}));
    return true;
  };
  if (!install()) {
    const observer = new MutationObserver(() => { if (install()) observer.disconnect(); });
    globalThis.__breezerAIBoot = { sessionId:${JSON.stringify(id)}, observer };
    observer.observe(document, { childList:true, subtree:true });
  }
})();`;

export class BrowserTools {
  constructor(api, onStop = () => {}, overlayLabel, compactOverlay = false) {
    this.api = api;
    this.overlayLabel = overlayLabel;
    this.compactOverlay = compactOverlay;
    this.onStop = onStop;
    this.grants = new Map();
    this.session = null;
    // captureVisibleTab reads whichever tab is active in the window, so count
    // activations to discard pixels when the user switched tabs during capture.
    this.activations = 0;
    if (!overlayLabel) api.tabs?.onActivated?.addListener(() => { this.activations++; });
  }

  authorize(tab) {
    if (tab?.id !== undefined && isWebURL(tab.url)) this.grants.set(tab.id, new URL(tab.url).origin);
  }

  async probeGrant(tab) {
    if (!tab || !isWebURL(tab.url)) return false;
    try {
      // Native Cmd+K grants activeTab without dispatching an extension command.
      const result = await this.api.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: () => location.origin });
      return result[0]?.result === new URL(tab.url).origin;
    } catch { return false; }
  }

  async current(windowId, selection) {
    const [tab] = await this.api.tabs.query({ active: true, ...(windowId === undefined ? { currentWindow: true } : { windowId }) });
    // The first capture uses only the page selected for this Send. It must
    // neither publish a grant nor fall back to a grant for another page.
    if (selection) {
      if (tab?.id !== selection.id || tab.url !== selection.url) throw new Error('The page changed during capture. Send again from the page you want to share.');
      return tab;
    }
    if (!tab || !isWebURL(tab.url) || this.grants.get(tab.id) !== new URL(tab.url).origin) throw new Error('Open Breezer AI with Cmd+K or its toolbar button on this web page to allow page access.');
    return tab;
  }

  assertSession(session) {
    if (session.stopped || this.session !== session) throw new Error('Browser control stopped.');
  }

  async requireControl(session) {
    let reason;
    try {
      const settings = await this.api.storage.local.get(CONTROL_ENABLED_KEY);
      if (settings[CONTROL_ENABLED_KEY] === false) reason = CONTROL_DISABLED;
    } catch {
      reason = 'Could not verify browser control settings. Try again.';
    }
    if (reason) {
      if (session) await this.stop(session, reason);
      throw Object.assign(new Error(reason), { source: 'browser-control' });
    }
    if (session) this.assertSession(session);
  }

  async activeTab(session) {
    this.assertSession(session);
    const [tab] = await this.api.tabs.query({ active: true, windowId: session.tab.windowId });
    this.assertSession(session);
    if (!tab || tab.id !== session.tab.id || !isWebURL(tab.url) ||
        (session.initialUrl && tab.url !== session.initialUrl)) {
      const error = new Error('The active page changed or is not a web page. Browser control stopped.');
      void this.stop(session, error.message);
      throw error;
    }
    session.tab = { ...tab };
    return tab;
  }

  async check(session) {
    this.assertSession(session);
    if (session.ready) await session.ready;
    return this.activeTab(session);
  }

  async protocol(session, method, params = {}, onResult = () => {}, guard) {
    await this.activeTab(session);
    // A page check (such as a hit test) runs after a tab query, and a fresh query
    // still comes right before the command.
    if (guard?.verify) { await guard.verify(); await this.activeTab(session); }
    // The final checks are synchronous, so nothing can run between them and the send.
    this.assertSession(session);
    guard?.check?.();
    const pending = this.api.debugger.sendCommand({ tabId: session.tab.id }, method, params).then(result => { onResult(result); return result; });
    session.pending.add(pending);
    if (method === 'Page.addScriptToEvaluateOnNewDocument') session.installing = pending;
    try {
      const result = await pending;
      this.assertSession(session);
      return result;
    } finally { session.pending.delete(pending); }
  }

  async world(session) {
    const { frameTree } = await this.protocol(session, 'Page.getFrameTree');
    const frame = frameTree.frame;
    // The frame tree can reflect a navigation before tabs.query does.
    if (session.initialUrl && (frame.url?.split('#')[0] !== session.initialUrl.split('#')[0] ||
        (session.initialLoader && session.initialLoader !== frame.loaderId))) {
      const error = new Error('The page changed before capture. Browser control stopped.');
      void this.stop(session, error.message);
      throw error;
    }
    if (session.initialUrl) session.initialLoader = frame.loaderId;
    if (!isWebURL(frame.url)) {
      const error = new Error('Browser control only works on http or https pages.');
      void this.stop(session, error.message);
      throw error;
    }
    const documentKey = `${frame.id}:${frame.loaderId}`;
    session.mainFrameId = frame.id;
    if (session.world?.documentKey === documentKey) return session.world;
    const { executionContextId } = await this.protocol(session, 'Page.createIsolatedWorld', { frameId: frame.id, worldName: CONTROL_WORLD });
    session.contextIds.add(executionContextId);
    session.world = { executionContextId, documentKey };
    return session.world;
  }

  async injectControl(session, operation, args = {}) {
    if (!pageOperations.has(operation)) throw new Error('Unsupported page operation.');
    const world = await this.world(session);
    const response = await this.protocol(session, 'Runtime.callFunctionOn', {
      executionContextId: world.executionContextId,
      functionDeclaration: pageContext.toString(),
      arguments: [{ value: operation }, { value: args }],
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'The page changed. Take a new snapshot.');
    return response.result?.value;
  }

  async inject(tabId, operation, args) {
    const results = await this.api.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: pageContext, args: [operation, args || {}] });
    if (!results[0] || results[0].error) throw new Error(results[0]?.error?.message || 'This page does not allow access. Reopen Breezer AI on a web page.');
    return results[0].result;
  }

  async captureMasked(session, key, options, timeoutMs = 15000) {
    const mask = operation => this.injectControl(session, operation, { agent: true, full: options.captureBeyondViewport });
    try {
      if (!(await mask('screenshot-mask'))?.ok) throw Object.assign(new Error('Cannot safely mask the screenshot.'), { reason: 'needs_human' });
      let timer;
      const capture = this.protocol(session, 'Page.captureScreenshot', options);
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Capture timed out.'), { reason: 'timeout' })), timeoutMs);
      });
      const { data } = await Promise.race([capture, timeout]).finally(() => clearTimeout(timer));
      if (!(await mask('screenshot-mask-check'))?.ok || (await this.world(session)).documentKey !== key) throw Object.assign(new Error('document_changed'), { reason: 'document_changed' });
      return data;
    } finally { await mask('screenshot-mask-stop').catch(() => {}); }
  }

  // Preview frames stay in the panel. Taking a new DOM snapshot here would
  // invalidate the element references between the model's tool calls.
  async preview(session) {
    if (session.keys.size || session.buttons.size) return;
    await this.requireControl(session);
    const tab = await this.check(session);
    const key = (await this.world(session)).documentKey;
    const data = await this.captureMasked(session, key, {
      format: 'jpeg', quality: 55, captureBeyondViewport: false,
    }, 2500);
    if (!data || data.length > 2 * 1024 * 1024 || (await this.check(session)).url !== tab.url) return;
    return { site: new URL(tab.url).host, image: 'data:image/jpeg;base64,' + data };
  }

  async snapshot(tab, session = null, screenshot = true, isActive = () => true, origin, selection) {
    if (session) await this.requireControl(session);
    const assertActive = () => { if (!isActive()) throw new Error('Request stopped.'); };
    const active = async () => {
      const latest = await (session ? this.check(session) : this.current(tab.windowId, selection));
      // A shared page stays bound to the origin the user chose to share.
      if (origin !== undefined && latest.id === tab.id && (!isWebURL(latest.url) || new URL(latest.url).origin !== origin)) throw new Error('The page changed. Send again from the page you want to share.');
      return latest;
    };
    const inject = (operation, args) => session ? this.injectControl(session, operation, args) : this.inject(tab.id, operation, args);
    assertActive();
    if ((await active()).id !== tab.id) throw new Error('The active page changed.');
    const context = await inject('snapshot');
    const documentKey = session?.world?.documentKey;
    assertActive();
    if (screenshot) {
      // Throttle before masking, so the mask is as fresh as possible when the pixels are taken.
      if (!session) {
        const delay = 550 - (Date.now() - (this.lastCapture || 0));
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      }
      if ((await active()).id !== tab.id) throw new Error('The active page changed.');
      const mask = await inject('screenshot-mask');
      try {
        await active();
        // Without a confirmed redaction mask, share the page text only.
        if (mask?.ok !== true) {
          // No screenshot.
        } else if (session) {
          assertActive();
          const capture = await this.protocol(session, 'Page.captureScreenshot', { format: 'jpeg', quality: 65, captureBeyondViewport: false });
          context.screenshot = `data:image/jpeg;base64,${capture.data}`;
        } else {
          const before = await active();
          if (before.id !== tab.id) throw new Error('The active page changed.');
          assertActive();
          this.lastCapture = Date.now();
          const activations = this.activations;
          const screenshot = await this.api.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 65 });
          const after = await active();
          // Any activation during capture may have put another tab's pixels in the image.
          if (after.id === tab.id && after.lastAccessed === before.lastAccessed && this.activations === activations) context.screenshot = screenshot;
        }
        // Drop the image if the mask no longer matched the page when it was taken.
        if (context.screenshot && (await inject('screenshot-mask-check'))?.ok !== true) delete context.screenshot;
      } finally {
        if (!session?.stopped) await inject('screenshot-mask-stop').catch(() => {});
      }
    }
    const finalTab = await active();
    assertActive();
    if (finalTab.id !== tab.id || finalTab.url !== context.url || (session && (await this.world(session)).documentKey !== documentKey)) throw new Error('The page changed during capture. Take a new snapshot.');
    return context;
  }

  async start(id, tab, isActive = () => true, onCreated = () => {}, selection) {
    await this.stop();
    await this.lastCleanup;
    if (this.pendingAttachment || this.pendingDetachment) throw new Error('The previous browser control connection is still stopping. Try again.');
    const initialTab = await this.current(tab.windowId, selection);
    await this.requireControl();
    if (!isActive() || initialTab.id !== tab.id) throw new Error('Browser control stopped.');
    const session = { id, tab: { ...initialTab }, stopped: false, attached: false, queue: Promise.resolve(), pending: new Set(), contextIds: new Set(), keys: new Map(), buttons: new Map(), inputAbort: new AbortController() };
    // Control may navigate only after the selected document has been captured
    // and validated by the request that opened this session.
    session.initialUrl = selection?.url;
    this.session = session;
    onCreated(session);
    try {
      this.pendingAttachment = session;
      session.attaching = this.api.debugger.attach({ tabId: tab.id }, '1.3').then(async () => {
        session.attached = true;
        if (session.stopped) await this.detach(session);
      }).finally(() => { if (this.pendingAttachment === session) this.pendingAttachment = null; });
      await session.attaching;
      await this.protocol(session, 'Page.enable');
      await this.protocol(session, 'Runtime.enable');
      await this.protocol(session, 'Runtime.addBinding', { name: STOP_BINDING, executionContextName: CONTROL_WORLD });
      await this.protocol(session, 'Page.addScriptToEvaluateOnNewDocument', { worldName: CONTROL_WORLD, source: overlayBootstrap(id) }, result => {
        session.bootScript = result.identifier;
      });
      await this.injectControl(session, 'overlay-start', { label: this.overlayLabel, compact: this.compactOverlay, sessionId: id });
      await this.check(session);
      return session;
    } catch (error) { await this.stop(session, error.message); throw error; }
  }

  async detach(session) {
    this.pendingDetachment = session;
    const pending = this.api.debugger.detach({ tabId: session.tab.id }).catch(() => {}).finally(() => {
      session.attached = false;
      if (this.pendingDetachment === session) this.pendingDetachment = null;
    });
    await bounded(pending);
  }

  async stop(session = this.session, reason) {
    if (!session) return;
    if (session.stopping) return session.stopping;
    session.stopped = true;
    session.inputAbort.abort();
    for (const input of [...session.keys.values(), ...session.buttons.values()]) clearTimeout(input.timer);
    clearTimeout(session.navigationTimeout);
    session.rejectReady?.(new Error('Browser control stopped.'));
    if (this.session === session) this.session = null;
    session.stopping = (async () => {
      if (session.attached) {
        let cleanupActive = true;
        const checkCleanup = () => {
          if (!cleanupActive || (this.session && this.session !== session)) throw new Error('Browser cleanup expired.');
        };
        const send = async (method, args = {}) => {
          checkCleanup();
          const result = await this.api.debugger.sendCommand({ tabId: session.tab.id }, method, args);
          checkCleanup();
          return result;
        };
        await bounded((async () => {
          // Only release input already owned by this tab session during cleanup.
          await Promise.all([
            ...[...session.keys.values()].map(({ params }) => send('Input.dispatchKeyEvent', { type: 'keyUp', ...params }).catch(() => {})),
            ...[...session.buttons.values()].map(({ params }) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...params, buttons: 0, clickCount: 1 }).catch(() => {})),
          ]);
          session.keys.clear();
          session.buttons.clear();
          await send('Runtime.removeBinding', { name: STOP_BINDING }).catch(() => {});
          if (session.installing) await session.installing.catch(() => {});
          checkCleanup();
          if (session.bootScript) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: session.bootScript }).catch(() => {});
          const { frameTree } = await send('Page.getFrameTree');
          if (isWebURL(frameTree.frame.url)) {
            const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: CONTROL_WORLD });
            await send('Runtime.callFunctionOn', { executionContextId, functionDeclaration: pageContext.toString(), arguments: [{ value: 'overlay-stop' }, { value: { sessionId: session.id } }], returnByValue: true, awaitPromise: true });
          }
        })(), this.overlayLabel ? 75 : 750);
        cleanupActive = false;
        await this.detach(session);
      }
      this.onStop(session.id, reason);
    })();
    this.lastCleanup = session.stopping;
    return session.stopping;
  }

  navigationStarted(session) {
    if (session.stopped || session.ready) return;
    if ([...session.keys.values(), ...session.buttons.values()].some(input => input.persistent)) { void this.stop(session); return; }
    session.ready = new Promise((resolve, reject) => { session.resolveReady = resolve; session.rejectReady = reject; });
    session.ready.catch(() => {});
    session.navigationTimeout = setTimeout(() => {
      const error = new Error('The page took too long to load. Browser control stopped.');
      session.rejectReady?.(error);
      void this.stop(session, error.message);
    }, 30000);
  }

  async navigationComplete(session) {
    if (session.stopped || !session.ready) return;
    try {
      const tab = await this.activeTab(session);
      if (tab.status === 'loading') return;
      await this.injectControl(session, 'overlay-start', { label: this.overlayLabel, compact: this.compactOverlay, sessionId: session.id });
      if (session.stopped) return;
      const latest = await this.activeTab(session);
      if (latest.status === 'loading') return;
      clearTimeout(session.navigationTimeout);
      session.resolveReady();
      session.ready = null;
    } catch (error) {
      if (!session.stopped) { session.rejectReady?.(error); await this.stop(session, error.message); }
    }
  }

  debuggerEvent(source, method, params) {
    const session = this.session;
    if (!session || session.stopped || source.tabId !== session.tab.id) return;
    if (method === 'Runtime.executionContextCreated' && params.context?.name === CONTROL_WORLD && params.context.auxData?.frameId === session.mainFrameId) session.contextIds.add(params.context.id);
    else if (method === 'Runtime.executionContextDestroyed') session.contextIds.delete(params.executionContextId);
    else if (method === 'Runtime.executionContextsCleared') { session.contextIds.clear(); session.world = null; session.generation = (session.generation || 0) + 1; }
    else if (method === 'Runtime.bindingCalled' && params.name === STOP_BINDING && session.contextIds.has(params.executionContextId)) {
      try {
        const message = JSON.parse(params.payload);
        if (message.sessionId !== session.id) return;
        if (message.kind === 'ready') void this.injectControl(session, 'overlay-start', { label: this.overlayLabel, compact: this.compactOverlay, sessionId: session.id }).catch(() => {});
        else void this.stop(session);
      } catch {}
    } else if (method === 'Page.frameStartedLoading' && params.frameId === session.mainFrameId) {
      session.generation = (session.generation || 0) + 1;
      this.navigationStarted(session);
    }
    else if (method === 'Page.loadEventFired') void this.navigationComplete(session);
  }

  async command(session, method, params, focus = {}, documentKey, verify) {
    await this.check(session);
    try { await this.injectControl(session, 'control-check', { sessionId: session.id }); }
    catch (error) { await this.stop(session, error.message); throw error; }
    await this.check(session);
    if (focus.focusId || focus.elementId) await this.injectControl(session, 'check-focus', focus);
    // Coordinates resolved in one document must not land in the next one.
    // Recorded before the frame-tree read, so a navigation reported while it is in flight is caught.
    const generation = session.generation;
    if (documentKey !== undefined && (await this.world(session)).documentKey !== documentKey) throw new Error('The page changed. Take a new snapshot.');
    await this.protocol(session, method, params, undefined, documentKey === undefined && !verify ? undefined : {
      verify,
      check: () => { if (documentKey !== undefined && session.generation !== generation) throw new Error('The page changed. Take a new snapshot.'); },
    });
    await this.check(session);
  }

  execute(session, name, args = {}) {
    const work = session.queue.then(() => this.perform(session, name, args)).catch(async error => {
      if (session.keys.size || session.buttons.size) await this.stop(session, error.message);
      throw error;
    });
    session.queue = work.catch(() => {});
    return work;
  }

  async mouse(session, args) {
    const { action, x, y } = args;
    const button = args.button ?? 'left';
    if (!['move', 'click', 'down', 'up'].includes(action) || !Object.hasOwn(mouseButtons, button) || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || (action === 'move' && args.button !== undefined)) throw new Error('Choose a mouse action, left/right/middle button and finite viewport coordinates.');
    if (action === 'up' && !session.buttons.has(button)) throw new Error('This mouse button is not held by Breezer.');
    if (['click', 'down'].includes(action) && session.buttons.has(button)) throw new Error('This mouse button is already held. Release it first.');
    const point = { x, y };
    await this.injectControl(session, 'resolve-point', point);
    const documentKey = session.world?.documentKey;
    await this.injectControl(session, 'pointer', { sessionId: session.id, ...point });
    const buttons = () => [...session.buttons.keys()].reduce((mask, button) => mask | mouseButtons[button], 0);
    const send = async params => {
      await this.injectControl(session, 'resolve-point', point);
      await this.command(session, 'Input.dispatchMouseEvent', params, {}, documentKey);
    };
    try {
      await send({ type: 'mouseMoved', ...point, buttons: buttons() });
      for (const held of session.buttons.values()) Object.assign(held.params, point);
      if (action === 'move') return;
      if (action === 'click' || action === 'down') {
        this.assertSession(session);
        session.buttons.set(button, { params: { ...point, button }, persistent: action === 'down', timer: setTimeout(() => { void this.stop(session); }, maxHoldMs) });
        await send({ type: 'mousePressed', ...point, button, buttons: buttons(), clickCount: 1 });
        if (action === 'down') return;
      }
      await send({ type: 'mouseReleased', ...point, button, buttons: buttons() & ~mouseButtons[button], clickCount: 1 });
      clearTimeout(session.buttons.get(button)?.timer);
      session.buttons.delete(button);
      await this.injectControl(session, 'bind-editor', point);
    } catch (error) { await this.stop(session, error.message); throw error; }
  }

  waitForRelease(session, milliseconds) {
    this.assertSession(session);
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        session.inputAbort.signal.removeEventListener('abort', abort);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error('Browser control stopped.'));
      const timer = setTimeout(() => finish(), milliseconds);
      session.inputAbort.signal.addEventListener('abort', abort, { once: true });
    });
  }

  async key(session, args) {
    const params = keyParams(args.key);
    if (args.shift !== undefined && (args.shift !== true || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(args.key) || (args.action !== undefined && args.action !== 'press') || args.holdMs !== undefined)) throw new Error('Shift is only allowed for a navigation key press.');
    if (args.shift) params.modifiers = 8;
    const action = args.action ?? 'press';
    if (!['press', 'down', 'up'].includes(action) || (args.holdMs !== undefined && (action !== 'press' || !Number.isInteger(args.holdMs) || args.holdMs < 0 || args.holdMs > maxHoldMs))) throw new Error('Choose press, down or up; a press can hold for 0 to 5000 ms.');
    const focus = await this.injectControl(session, 'check-focus');
    // Keys pressed for one document must not reach the next one. Releasing a held key always goes through.
    const documentKey = session.world?.documentKey;
    if (action === 'up') {
      if (!session.keys.has(params.code)) throw new Error('This key is not held by Breezer.');
      await this.command(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params }, focus);
      clearTimeout(session.keys.get(params.code)?.timer);
      session.keys.delete(params.code);
      return;
    }
    if (session.keys.has(params.code)) throw new Error('This key is already held. Release it first.');
    this.assertSession(session);
    const held = { params, persistent: action === 'down' || args.holdMs > 0, timer: setTimeout(() => { void this.stop(session); }, action === 'down' ? maxHoldMs : maxHoldMs + 750) };
    session.keys.set(params.code, held);
    try {
      await this.command(session, 'Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(params.key.length === 1 ? { text: params.key, unmodifiedText: params.key } : {}) }, focus, documentKey);
      if (action === 'down') return;
      if (args.holdMs) await this.waitForRelease(session, args.holdMs);
      await this.injectControl(session, 'check-focus', focus);
      await this.command(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params }, focus);
      clearTimeout(held.timer);
      session.keys.delete(params.code);
    } catch (error) { await this.stop(session, error.message); throw error; }
  }

  async perform(session, name, args) {
    await this.check(session);
    // Read after queue and navigation waits, even if onChanged has not arrived.
    await this.requireControl(session);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid browser tool arguments.');
    if (name === 'browser_snapshot') return this.snapshot(session.tab, session);
    if (name === 'browser_click' || name === 'browser_type') {
      if (typeof args.elementId !== 'string') throw new Error('Choose an element from the latest snapshot.');
      if (name === 'browser_type' && args.mode !== undefined && !['replace', 'insert'].includes(args.mode)) throw new Error('Choose replace or insert typing.');
      if (name === 'browser_type' && (typeof args.text !== 'string' || args.text.length > 10000)) throw new Error('Enter text of at most 10,000 characters.');
      if (name === 'browser_type' && args.mode === 'insert') {
        const focus = await this.injectControl(session, 'editor-focus', { elementId: args.elementId });
        if (!focus?.focusId) throw new Error('Click the document editor before inserting text.');
        await this.command(session, 'Input.insertText', { text: args.text }, focus);
        return this.snapshot(session.tab, session);
      }
      const point = await this.injectControl(session, 'resolve', { elementId: args.elementId, typing: name === 'browser_type' });
      const documentKey = session.world?.documentKey;
      await this.check(session);
      await this.injectControl(session, 'pointer', { sessionId: session.id, ...point });
      await this.command(session, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, {}, documentKey);
      const currentPoint = await this.injectControl(session, 'resolve', { elementId: args.elementId, typing: name === 'browser_type' });
      if (currentPoint.x !== point.x || currentPoint.y !== point.y) throw new Error('This element moved. Take a new snapshot.');
      await this.command(session, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, {}, documentKey);
      await this.command(session, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, {}, documentKey);
      await this.injectControl(session, 'bind-editor', { elementId: args.elementId });
      if (name === 'browser_type') {
        const focus = await this.injectControl(session, 'select-content', { elementId: args.elementId });
        // Refuse to type if focus moved after the field was selected.
        await this.command(session, 'Input.insertText', { text: args.text }, focus?.focusId ? focus : { elementId: args.elementId });
      }
    } else if (name === 'browser_scroll') {
      if (!['up', 'down'].includes(args.direction) || (args.amount !== undefined && (!Number.isFinite(args.amount) || args.amount <= 0))) throw new Error('Choose up or down and a positive scroll amount.');
      // Wheel input goes to whatever is under the pointer; never an embedded frame.
      const point = await this.injectControl(session, 'scroll-point');
      const documentKey = session.world?.documentKey;
      await this.injectControl(session, 'pointer', { sessionId: session.id, ...point });
      // Recheck this exact point as close to dispatch as possible: a frame can move under it.
      await this.command(session, 'Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: Math.min(args.amount || 600, 3000) * (args.direction === 'up' ? -1 : 1) }, {}, documentKey,
        () => this.injectControl(session, 'scroll-point', point));
    } else if (name === 'browser_mouse') {
      await this.mouse(session, args);
    } else if (name === 'browser_key') {
      await this.key(session, args);
    } else if (name === 'browser_navigate') {
      if (!isWebURL(args.url) || new URL(args.url).username || new URL(args.url).password) throw new Error('Navigation requires a normal http or https URL.');
      await this.check(session);
      await this.injectControl(session, 'control-check', { sessionId: session.id });
      await this.check(session);
      this.assertSession(session);
      const pageLoading = session.ready;
      this.navigationStarted(session);
      this.assertSession(session);
      const ready = session.ready;
      try { await this.api.tabs.update(session.tab.id, { url: args.url }); }
      catch (error) {
        // This load never started, so release the wait that later tools share.
        if (!pageLoading && ready && session.ready === ready) {
          clearTimeout(session.navigationTimeout);
          session.resolveReady();
          session.ready = null;
        }
        throw error;
      }
      await this.check(session);
    } else throw new Error('This browser action is not allowed.');
    return this.snapshot(session.tab, session);
  }
}
