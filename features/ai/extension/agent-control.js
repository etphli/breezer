import { BrowserTools, CONTROL_ENABLED_KEY, isWebURL, keyParams } from './browser-tools.js';
import { agentReader } from './agent-reader.js';

export const AGENT_ENABLED = 'breezerAgentControlEnabled';
export const GRANTS = 'breezerAgentGrants';
export const CONSENT_GET = 'agent.consent.get';
export const CONSENT_REPLY = 'agent.consent.reply';
const chatMethods = new Set(['tabs', 'new-tab', 'switch-tab', 'close-tab', 'navigate', 'read-page', 'find',
  'get-page-text', 'table', 'download-text', 'click', 'drag', 'dialog', 'hover', 'type', 'form-input',
  'key', 'scroll', 'scroll-to', 'wait-for', 'screenshot']);
const scopes = ['owned-tabs'];
const pending = new Map();
export const pendingConsent = request => pending.get(request)?.details;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = (text, effect = 'none', data) => ({ ok: true, text, effect, ...(data ? { data } : {}) });
function fail(code, message = code, recovery) {
  throw Object.assign(new Error(message), { reason: code, recovery });
}
function failure(error, s) {
  const code = s?.stopped ? 'stopped' : error.reason || (s?.sent ? 'outcome_unknown' : 'document_changed');
  const recovery = error.recovery || (['stopped', 'disabled', 'not_granted'].includes(code) ? 'breezer status' :
    s?.current ? 'breezer read-page --tab ' + s.tabName(s.target || s.current) : 'breezer tabs');
  return { code: -32000, message: error.message, data: { code, recovery, effect: s?.sent ? 'unknown' : 'none', ...error.batch } };
}
function web(value) {
  if (!isWebURL(value) || new URL(value).username || new URL(value).password) fail('policy_refused', 'Use an HTTP(S) URL without credentials.', 'breezer tabs');
  return new URL(value).href;
}
const modifiers = keys => keys.reduce((mask, key) => {
  const bit = { alt: 1, ctrl: 2, meta: 4, shift: 8 }[key.toLowerCase()];
  if (!bit) fail('invalid_params', 'Unknown modifier.', 'breezer methods');
  return mask | bit;
}, 0);

// BrowserTools owns debugger setup, overlay, document guards and cleanup.
// The external grant is bound to a tab ID, independent of window selection.
class OwnedTab extends BrowserTools {
  constructor(api, owner, tab) {
    super(api, () => {}, owner.grant.program.name, owner.chat);
    this.owner = owner;
    this.tab = tab;
    this.dialogWaiters = new Set();
  }

  async current() { return this.api.tabs.get(this.tab.id); }

  assertSession(session) {
    this.owner.check();
    if (!this.owner.tabs.has(this.tab.id)) fail('tab_gone');
    super.assertSession(session);
  }

  async activeTab(session) {
    this.assertSession(session);
    const tab = await this.current();
    this.assertSession(session);
    if (!isWebURL(tab.url)) fail('policy_refused');
    return session.tab = this.tab = tab;
  }

  async stop(session = this.session, reason) {
    const result = super.stop(session, reason);
    if (session && !this.closing && !this.owner.stopped) this.owner.stop('stopped');
    return result;
  }

  async ready() {
    if (!this.starting) this.starting = (async () => {
      const session = await this.start(crypto.randomUUID(), this.tab, () => !this.closing && !this.owner.stopped);
      await this.protocol(session, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      return session;
    })();
    return this.starting;
  }

  async protocol(session, method, params, onResult, guard) {
    // Do the connection check synchronously at dispatch, after all asynchronous
    // hit tests. Cleanup and overlay commands belong to the session itself.
    if (method.startsWith('Input.') || (method === 'Runtime.callFunctionOn' && params.arguments[0]?.value === 'select')) {
      const check = guard?.check;
      guard = { ...guard, check: () => { check?.(); this.owner.checkCall(); } };
    }
    if (method === 'Page.handleJavaScriptDialog') return super.protocol(session, method, params, onResult, guard);
    // An input dispatch can remain pending until the dialog closes. Unwind
    // the action so the next call can answer it, without replaying input.
    if (this.dialog) throw this.dialogException();
    let interrupt;
    const opened = new Promise((_, reject) => {
      interrupt = () => reject(this.dialogException());
      this.dialogWaiters.add(interrupt);
    });
    try {
      return await Promise.race([super.protocol(session, method, params, onResult, guard), opened]);
    } finally { this.dialogWaiters.delete(interrupt); }
  }

  dialogException() {
    const canAnswer = ['alert', 'confirm'].includes(this.dialog?.type);
    const message = canAnswer ? 'Page ' + this.dialog.type + ' (untrusted): ' + JSON.stringify(this.dialog.message.slice(0, 500)) :
      'This dialog requires a person.';
    return Object.assign(new Error(message), { reason: canAnswer ? 'dialog_open' : 'needs_human',
      recovery: canAnswer ? 'breezer dialog dismiss --tab ' + this.owner.tabName(this.tab.id) : 'breezer handoff dialog' });
  }


  async read(method, params = {}, expected) {
    this.owner.checkCall();
    const session = await this.ready();
    const world = await this.world(session);
    if (expected && world.documentKey !== expected) fail('document_changed');
    // Disjoint number ranges prevent a ref from a previous document or tab
    // from accidentally identifying another element after navigation.
    world.start ??= this.owner.nextRange();
    const response = await this.protocol(session, 'Runtime.callFunctionOn', {
      executionContextId: world.executionContextId, functionDeclaration: agentReader.toString(),
      arguments: [{ value: method }, { value: { ...params, start: world.start } }],
      returnByValue: true, awaitPromise: true,
    });
    if (response.exceptionDetails || !response.result?.value) fail('document_changed');
    const value = response.result.value;
    if (value.error) fail(value.error, value.message);
    return value;
  }

  async resolve(p, key, timeout = 3000) {
    const end = Date.now() + timeout;
    for (;;) {
      try { return await this.read('resolve', { ...p, scroll: Boolean(p.ref) }, key); }
      catch (error) {
        if (!['obscured', 'not_actionable'].includes(error.reason) || Date.now() >= end) throw error;
        await delay(50);
      }
    }
  }

  async screenshot(p, key) {
    const session = this.session;
    const options = { format: 'png', captureBeyondViewport: Boolean(p.full && !p.ref) };
    if (p.ref || p.full) {
      const point = p.ref && await this.resolve(p, key);
      const { cssContentSize, cssLayoutViewport } = await this.protocol(session, 'Page.getLayoutMetrics');
      options.clip = { scale: 1, ...(point ? { ...point.rect, x: point.rect.x + cssLayoutViewport.pageX, y: point.rect.y + cssLayoutViewport.pageY } : cssContentSize) };
    }
    const data = await this.captureMasked(session, key, options);
    return ok('PNG screenshot', 'none', { base64: data });
  }

  async action(method, p, key) {
    if (method !== 'click' || !p.name) return this.dispatch(method, p, key);
    // A name asks us to find the current unique control. An explicit ref
    // always means that exact DOM node and must never be retargeted.
    const end = Date.now() + 3000;
    const attempt = { pressed: false };
    for (;;) {
      try {
        const { ref } = await this.read('by-name', p, key);
        return await this.dispatch(method, { ...p, ref }, key, attempt);
      } catch (error) {
        if (attempt.pressed || !['not_actionable', 'stale_ref'].includes(error.reason) || Date.now() >= end) throw error;
        await delay(75);
      }
    }
  }

  async dispatch(method, p, key, attempt) {
    const session = this.session;
    const send = (command, args, verify) => this.command(session, 'Input.' + command, args, {}, key, async () => {
      await verify();
      if (attempt && args.type === 'mousePressed') attempt.pressed = true;
      this.owner.sent = true;
    });
    if (method === 'key') {
      for (let i = 0; i < (p.repeat || 1); i++) for (const combo of p.keys.trim().split(/\s+/)) {
        const parts = combo.split('+');
        const name = parts.pop();
        let args;
        try { args = keyParams(name.length === 1 ? name.toLowerCase() : name); }
        catch { fail('invalid_params', 'Unsupported key.', 'breezer methods'); }
        args.modifiers = modifiers(parts);
        if ((args.modifiers & 6) && /^[cvx]$/i.test(name)) fail('policy_refused', 'Clipboard shortcuts are unavailable.');
        const focus = () => this.read('focus', {}, key);
        const text = args.key.length === 1 && !(args.modifiers & 7) ? (args.modifiers ? args.key.toUpperCase() : args.key) : undefined;
        await send('dispatchKeyEvent', { ...args, type: 'keyDown', text }, focus);
        await send('dispatchKeyEvent', { ...args, type: 'keyUp' }, async () => {});
      }
      return;
    }
    const typing = method === 'type' || method === 'form-input';
    if (!typing || p.ref) {
      const point = await this.resolve(p, key);
      if (method === 'scroll-to') return;
      const { x, y } = point;
      const coords = { x, y, modifiers: modifiers(p.modifiers || []) };
      const verify = () => this.read('verify', { x, y, ref: p.ref, name: p.name }, key);
      await this.injectControl(session, 'pointer', { sessionId: session.id, x, y });
      const mouse = (type, args, guard = verify) => send('dispatchMouseEvent', { ...coords, type, ...args }, guard);
      if (method === 'drag') {
        if (p.ref === p.to) fail('invalid_params', 'Choose two different elements.');
        const end = await this.read('resolve', { ref: p.to }, key);
        const destination = { x: end.x, y: end.y };
        const checkEnd = () => this.read('verify', { ...destination, ref: p.to }, key);
        await mouse('mouseMoved');
        await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 });
        try {
          for (let i = 1; i <= 5; i++) {
            const next = { x: x + (end.x - x) * i / 5, y: y + (end.y - y) * i / 5 };
            await this.injectControl(session, 'pointer', { sessionId: session.id, ...next });
            await mouse('mouseMoved', { ...next, button: 'left', buttons: 1 },
              () => this.read('verify', next, key));
          }
          await mouse('mouseMoved', { ...destination, button: 'left', buttons: 1 }, checkEnd);
          await mouse('mouseReleased', { ...destination, button: 'left', buttons: 0, clickCount: 1 }, checkEnd);
        } catch (error) {
          // Never release over an unverified drop target.
          await this.protocol(session, 'Input.cancelDragging').catch(() => {});
          this.owner.stop('stopped');
          throw error;
        }
        return;
      }
      if (method === 'scroll') {
        const amount = (p.amount || 600) * (['up', 'left'].includes(p.direction) ? -1 : 1);
        const horizontal = ['left', 'right'].includes(p.direction);
        return mouse('mouseWheel', { deltaX: horizontal ? amount : 0, deltaY: horizontal ? 0 : amount });
      }
      if (method === 'form-input' && point.tag === 'select') {
        await this.injectControl(session, 'control-check', { sessionId: session.id });
        this.owner.sent = true;
        return this.read('select', { ...p, x, y }, key);
      }
      const toggle = method === 'form-input' && ['checkbox', 'radio'].includes(point.type);
      if (typing && !toggle && (!point.editable || Array.isArray(p.value))) fail('not_actionable', 'Choose an editable field.');
      if (toggle && typeof p.value !== 'boolean') fail('invalid_params');
      if (toggle && p.value === point.checked) return;
      if (toggle && point.type === 'radio' && !p.value) fail('not_actionable');
      await mouse('mouseMoved');
      if (method === 'hover') return;
      const button = p.button || 'left';
      for (let clickCount = 1; clickCount <= (p.count || 1); clickCount++) {
        await mouse('mousePressed', { button, clickCount, buttons: { left: 1, right: 2, middle: 4 }[button] });
        await mouse('mouseReleased', { button, clickCount, buttons: 0 }, async () => {});
      }
      if (toggle) return;
    }
    if (typing) {
      const focus = { ref: p.ref, typing: true };
      const selected = await this.read('focus', { ...focus, select: !p.append }, key);
      await send('insertText', { text: String(p.text ?? p.value) }, async () => {
        if ((await this.read('focus', focus, key)).ref !== selected.ref) fail('not_actionable');
      });
    }
  }
}

class Session {
  constructor(api, name, onEnd, prompt, owner) {
    this.owner = owner;
    this.prompt = prompt;
    this.api = api;
    this.name = name;
    this.onEnd = onEnd;
    this.clients = new Set();
    this.queue = Promise.resolve();
    this.tabs = new Map();
    this.ids = new Map();
    this.nextTab = 1;
    this.changes = [];
    this.grouping = Promise.resolve();
    this.range = 1;
    this.abort = new AbortController();
  }

  touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop('stopped'), 15 * 60 * 1000);
  }

  notify(event) {
    for (const client of this.clients) if (client.granted) client.post({ type: 'agent.event', event });
  }

  checkCall() {
    this.check();
    if (this.active?.disconnected) fail('stopped');
  }

  nextRange() {
    const start = this.range;
    this.range += 1_000_000_000;
    return start;
  }

  check() {
    if (this.grant?.expires && Date.now() >= this.grant.expires) this.stop('revoked');
    if (this.stopped) fail('stopped');
  }

  stop(type) {
    if (this.stopped) return;
    this.stopped = true;
    this.onEnd();
    clearTimeout(this.idle);
    this.abort.abort();
    this.deny?.();
    clearTimeout(this.expiry);
    for (const tool of this.tabs.values()) {
      tool.closing = true;
      void tool.stop();
    }
    // A group can also contain tabs the person dragged in. Never close by
    // group ID. A pinned or moved tab is the person's to keep.
    this.cleanup = Promise.all([...this.tabs.values()].map(async tool => {
      await this.grouping.catch(() => {});
      const tab = await this.api.tabs.get(tool.tab.id).catch(() => null);
      if (!tab || tab.windowId !== this.windowId || tab.pinned) return;
      if (tool.groupId === undefined ? tab.groupId >= 0 : tab.groupId !== tool.groupId) return;
      if (tool.shared) await this.api.tabs.ungroup([tab.id]).catch(() => {});
      else await this.api.tabs.remove(tab.id).catch(() => {});
    }));
    this.tabs.clear();
    this.ids.clear();
    if (type) this.notify({ type });
    this.release?.();
  }

  tabName(id) { return this.tabs.get(id)?.shortId; }

  removed(id) {
    const tool = this.tabs.get(id);
    if (!tool) return;
    tool.closing = true;
    this.tabs.delete(id);
    this.ids.delete(tool.shortId);
    void tool.stop();
    if (this.current === id) this.current = this.tabs.keys().next().value;
    if (!this.tabs.size) this.group = undefined;
    const event = { type: 'tab_closed', tab_id: tool.shortId };
    this.changes.push(event);
    this.notify(event);
  }

  async adopt(tab, shared = false) {
    this.check();
    if (this.tabs.has(tab.id)) return;
    const tool = new OwnedTab(this.api, this, tab);
    tool.shared = shared;
    tool.shortId = 't' + this.nextTab++;
    this.ids.set(tool.shortId, tab.id);
    this.tabs.set(tab.id, tool);
    this.changes.push({ type: 'tab_opened', tab_id: this.tabName(tab.id) });
    this.grouping = this.grouping.then(async () => {
      this.check();
      const groupId = await this.api.tabs.group({ tabIds: [tab.id], ...(this.group === undefined ? {} : { groupId: this.group }) });
      tool.groupId = groupId;
      if (this.stopped || tool.closing) return;
      this.group = groupId;
      await this.api.tabGroups.update(groupId, { title: 'Agent · ' + this.grant.program.name, color: 'green' });
    });
    await this.grouping;
    this.check();
    await this.loaded(tool);
  }

  async loaded(tool) {
    const end = Date.now() + 30000;
    for (;;) {
      this.check();
      const tab = tool.tab = await tool.current();
      if (tab.status !== 'loading' && !tab.pendingUrl) {
        if (isWebURL(tab.url)) await tool.ready();
        return tab;
      }
      if (Date.now() > end) fail('timeout', 'Page is still loading.');
      await delay(50);
    }
  }

  inventory() {
    return Array.from(this.tabs.values(), ({ tab }) => ({
      tab_id: this.tabName(tab.id), title: tab.title || '', url: tab.url, active: Boolean(tab.active),
    }));
  }

  async run(method, p = {}) {
    this.checkCall();
    this.target = undefined;
    if (method === 'batch') {
      if (!p.steps?.length || p.steps.length > 50) fail('invalid_params');
      const results = [];
      for (const step of p.steps) {
        try {
          if (step.method === 'batch') fail('invalid_params');
          results.push(await this.run(step.method, step.params));
        } catch (error) {
          error.batch = { results, failed: results.length, skipped: p.steps.length - results.length - 1 };
          throw error;
        }
      }
      return ok(results.map(r => r.text).join('\n'), results.some(r => r.effect === 'applied') ? 'applied' : 'none', { results });
    }
    if (method === 'tabs' || method === 'status') {
      const tabs = this.inventory();
      const text = tabs.map(t => [t.tab_id, t.title, t.url].join('  ')).join('\n');
      return method === 'tabs' ? ok(text, 'none', { tabs }) :
        ok([this.grant.program.name, this.current ? this.tabName(this.current) : 'No current tab', text].join('\n'), 'none',
          { connection: this.active.connection, session: this.name, grant: this.grant, current: this.current && this.tabName(this.current), tabs });
    }
    if (method === 'claim-tab') {
      const eligible = tab => tab && tab.incognito === false && tab.groupId === -1 &&
        !tab.pinned && !tab.discarded && tab.status === 'complete' && !tab.pendingUrl &&
        !this.owner(tab.id) && isWebURL(tab.url) && !new URL(tab.url).username && !new URL(tab.url).password;
      const tabs = await this.api.tabs.query({ windowType: 'normal',
        ...(this.windowId ? { windowId: this.windowId } : { lastFocusedWindow: true }) });
      const choices = tabs.filter(eligible).map(({ id, title, url, windowId }) => ({ id, title, url, windowId }));
      this.checkCall();
      // Only the extension prompt receives this inventory. A denied choice
      // reveals neither a title nor an address to the requesting program.
      const decision = await this.prompt(this, { program: this.grant.program, choices }, 55000);
      this.checkCall();
      const selected = choices.find(item => item.id === decision?.tab);
      if (!selected) fail('not_granted', 'No tab was shared.');
      const tab = await this.api.tabs.get(selected.id).catch(() => null);
      this.checkCall();
      if (!eligible(tab) || tab.url !== selected.url || tab.windowId !== selected.windowId)
        fail('document_changed', 'The selected tab changed. Ask the user to choose again.');
      this.sent = true;
      this.windowId = tab.windowId;
      this.current = tab.id;
      try { await this.adopt(tab, true); }
      catch (error) { this.stop('stopped'); throw error; }
      return { ...ok('Tab shared', 'applied'), tab_id: this.tabName(tab.id), ...await this.tabs.get(tab.id).read('read-page') };
    }
    if (method === 'new-tab') {
      const url = p.url === undefined ? 'about:blank' : web(p.url);
      this.sent = true;
      const tab = await this.api.tabs.create({ url, active: p.foreground === true, ...(this.windowId ? { windowId: this.windowId } : {}) });
      if (this.stopped || tab.incognito || (this.windowId && this.windowId !== tab.windowId)) {
        await this.api.tabs.remove(tab.id).catch(() => {});
        fail('stopped');
      }
      this.windowId = tab.windowId;
      this.current = tab.id;
      try { await this.adopt(tab); }
      catch (error) { this.stop('stopped'); throw error; }
      const tool = this.tabs.get(tab.id);
      if (p.url === undefined || !tool) return { ...ok(this.tabName(tab.id), 'applied'), tab_id: this.tabName(tab.id) };
      // Return the first read with the tab, as navigate does, to save the agent a call.
      try { await delay(40); await this.loaded(tool); } catch { fail('navigation_failed'); }
      await tool.check(await tool.ready());
      const first = await tool.read('read-page', {});
      const page = first.text || first.next_cursor ? first : await tool.read('get-page-text');
      return { ...ok('', 'applied'), tab_id: this.tabName(tab.id), ...page };
    }
    const id = this.target = p.tab ? this.ids.get(p.tab) : this.current;
    const tool = this.tabs.get(id);
    if (!tool) fail('tab_gone', 'Choose an owned tab.', 'breezer tabs');
    const tab_id = this.tabName(id);
    if (method === 'dialog') {
      if (!tool.dialog) fail('invalid_params', 'There is no open dialog.');
      if (!['alert', 'confirm'].includes(tool.dialog.type)) throw tool.dialogException();
      const dialog = tool.dialog;
      await tool.protocol(tool.session, 'Page.handleJavaScriptDialog', { accept: p.action === 'accept' }, undefined, {
        check: () => {
          this.checkCall();
          if (tool.dialog !== dialog) fail('document_changed');
          this.sent = true;
        },
      });
      if (tool.dialog === dialog) tool.dialog = undefined;
      return { ...ok('Dialog ' + (p.action === 'accept' ? 'accepted' : 'dismissed'), 'applied'), tab_id };
    }
    if (method === 'handoff') {
      if (!isWebURL(tool.tab.url)) fail('policy_refused');
      this.paused = true;
      this.notify({ type: 'human_needed', tab_id });
      try {
        await this.api.tabs.update(id, { active: true });
        await this.api.windows.update?.(tool.tab.windowId, { focused: true });
        this.checkCall();
        const decision = await this.prompt(this, { program: this.grant.program,
          handoff: { reason: p.reason, message: p.message, origin: new URL(tool.tab.url).origin } }, 590000);
        this.checkCall();
        if (decision !== 'resume' || !this.tabs.has(id)) fail('stopped');
        this.paused = false;
        this.notify({ type: 'human_done', tab_id });
        return { ...ok('Control resumed. Read the page again.', 'applied'), tab_id };
      } finally {
        if (this.paused) this.stop('stopped');
      }
    }
    if (method === 'switch-tab') {
      this.current = id;
      return { ...ok(tab_id, 'applied'), tab_id };
    }
    if (method === 'close-tab') {
      if (tool.shared) fail('policy_refused', 'End the session to release a shared tab.', 'breezer close-session');
      this.sent = tool.closing = true;
      await this.api.tabs.remove(id);
      this.removed(id);
      return ok('Closed ' + tab_id, 'applied');
    }
    if (method === 'navigate') {
      const command = new Map([['back', 'goBack'], ['forward', 'goForward'], ['reload', 'reload']]).get(p.url);
      const url = command ? null : web(p.url);
      this.sent = true;
      try {
        if (command) await this.api.tabs[command](id);
        else await this.api.tabs.update(id, { url });
        await delay(40);
        await this.loaded(tool);
      } catch { fail('navigation_failed'); }
    }
    if (!isWebURL(tool.tab.url)) fail('policy_refused', 'Navigate to an HTTP(S) page first.', 'breezer tabs');
    const session = await tool.ready();
    await tool.check(session);
    const key = (await tool.world(session)).documentKey;
    const observe = async (name, args, effect = 'none') => ({ ...ok('', effect), tab_id, ...await tool.read(name, args) });
    if (method === 'find') {
      // Find doesn't expose a cursor. Continue bounded page walks until
      // we have matches, while yielding to Stop between chunks.
      let page, cursor;
      const end = Date.now() + 3000;
      do {
        page = await tool.read('find', { ...p, cursor }, key);
        cursor = page.next_cursor;
      } while (!page.text && cursor && Date.now() < end);
      if (!page.text && cursor) fail('timeout');
      return { ...ok(page.text), generation: page.generation, tab_id };
    }
    if (['read-page', 'get-page-text', 'table'].includes(method)) return observe(method, p);
    if (method === 'download-text') {
      await tool.resolve(p, key);
      await tool.injectControl(session, 'control-check', { sessionId: session.id });
      return { ...ok(''), tab_id, ...await tool.read(method, p, key) };
    }
    if (method === 'screenshot') return { ...await tool.screenshot(p, key), tab_id };
    if (method === 'wait-for') {
      const end = Date.now() + Math.min(p.timeout || 5000, 30000);
      do {
        this.checkCall();
        const tab = await tool.current();
        if (p.url && tab.url.includes(p.url) || p.idle && tab.status === 'complete') return observe('read-page');
        if (p.text) {
          let cursor;
          do {
            const page = await tool.read('get-page-text', { cursor });
            if (page.text.slice(page.text.indexOf('\n') + 1, page.text.lastIndexOf('\n')).includes(p.text)) return observe('read-page');
            cursor = page.next_cursor;
          } while (cursor && Date.now() < end);
        }
        if (p.ref) {
          await tool.resolve(p, key, end - Date.now());
          return observe('read-page');
        }
        await delay(50);
      } while (Date.now() < end);
      fail('timeout');
    }
    if (method !== 'navigate') {
      if (!['click', 'drag', 'hover', 'scroll', 'scroll-to', 'key', 'type', 'form-input'].includes(method)) fail('invalid_params');
      await tool.action(method, p, key);
      await delay(40);
      await tool.check(session);
    }
    return observe('read-page', {}, 'applied');
  }
}

export function installAgentControl(api, host) {
  const sessions = new Map();
  const connections = new Map();
  // Chat sessions have no socket, grant token or external connection.
  const chats = new Set();
  const allSessions = () => new Set([...sessions.values(), ...chats]);
  const owner = id => [...allSessions()].find(s => s.tabs.has(id));
  const storage = api.storage.local;
  let port, retry, backoff = 250, revision = 0, enabled = false;
  let edits = Promise.resolve();
  const grants = async () => (await storage.get(GRANTS))[GRANTS] || [];
  function editGrants(change) {
    const edit = edits.then(async () => storage.set({ [GRANTS]: change(await grants()) }));
    edits = edit.catch(() => {});
    return edit;
  }
  const consentURL = request => api.runtime.getURL('agent-consent.html?request=' + request);
  api.runtime.onMessage.addListener((message, sender, reply) => {
    const { type, request, decision } = message || {};
    if (type === 'agent.revoke') {
      if (sender.id !== api.runtime.id || sender.frameId > 0 || sender.tab?.incognito ||
          sender.url?.split(/[?#]/)[0] !== api.runtime.getURL('workspace.html')) return;
      if (message.all !== true && !message.id) return;
      // Approvals and revocations must read and write the grant list in order.
      editGrants(list => message.all === true ? [] : list.filter(g => g.id !== message.id))
        .then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    }
    if (![CONSENT_GET, CONSENT_REPLY].includes(type) || sender.id !== api.runtime.id ||
        sender.url !== consentURL(request) || sender.frameId > 0) return;
    if (type === CONSENT_GET) return reply(pendingConsent(request) || null);
    pending.get(request)?.finish(decision);
    reply(true);
  });

  function prompt(s, details, duration) {
    const request = crypto.randomUUID();
    const expiresAt = Date.now() + duration;
    return new Promise(resolve => {
      const finish = decision => {
        if (!pending.delete(request)) return;
        clearTimeout(timer);
        s.deny = undefined;
        resolve(Date.now() >= expiresAt ? 'deny' : decision);
      };
      const deny = s.deny = () => finish('deny');
      const timer = setTimeout(deny, duration);
      pending.set(request, { details: { ...details, expiresAt }, finish });
      api.windows.create({ type: 'popup', focused: true, url: consentURL(request), width: 480, height: 620 })
        .then(win => { if (pending.has(request)) pending.get(request).windowId = win?.id; }, deny);
    });
  }
  api.windows?.onRemoved?.addListener(id => {
    for (const item of pending.values()) if (item.windowId === id) item.finish('deny');
  });
  async function authorize(s, peer) {
    const program = peer?.program;
    if (!program?.name || typeof program.id !== 'string') fail('not_granted');
    const existing = (await grants()).find(g => program.id && g.program.id === program.id &&
      g.program.kind === program.kind && g.scopes.includes(scopes[0]) &&
      (g.mode === 'always' && program.kind === 'signed' || g.mode === 'timed' && g.expires > Date.now()));
    s.check();
    if (existing) return existing;
    const mode = await prompt(s, { program, peer, scopes, label: peer.displayLabel }, 60000);
    s.check();
    if (!['once', 'timed', 'always'].includes(mode) || (mode === 'always' && (program.kind !== 'signed' || !program.id))) fail('not_granted');
    const created = Date.now();
    const grant = { id: crypto.randomUUID(), program, mode, scopes, created, expires: mode === 'timed' ? created + 1800000 : null };
    await editGrants(list => [...list, grant]);
    if (mode === 'once') {
      s.release = () => void editGrants(list => list.filter(g => g.id !== grant.id)).catch(() => {});
      if (s.stopped) s.release();
    }
    return grant;
  }

  function disconnect(client) {
    if (!client) return;
    client.disconnected = true;
    connections.delete(client.connection);
    const s = client.session;
    s.clients.delete(client);
    if (s.active === client && (s.paused || s.deny)) s.stop('stopped');
    else if (!s.grant && !s.clients.size) s.stop();
  }

  async function execute(client, { method, params, id }) {
    if (client.disconnected) return;
    const s = client.session;
    const response = { type: 'agent.result', id };
    let cancel;
    try {
      s.check();
      s.active = client;
      s.sent = false;
      s.touch();
      if (method === 'close-session') {
        s.stop('stopped');
        await s.cleanup;
        client.post({ ...response, result: ok('Session closed', 'applied') });
        return;
      }
      const cancelled = new Promise((_, reject) => {
        cancel = () => reject(new Error('Browser control stopped.'));
        s.abort.signal.addEventListener('abort', cancel, { once: true });
      });
      const result = await Promise.race([s.run(method, params), cancelled]);
      s.checkCall();
      if (s.changes.length) {
        result.browser_state = { tabs: s.inventory(), state_changes: s.changes };
        for (const change of s.changes) {
          if (change.type === 'tab_opened' && change.tab_id !== result.tab_id)
            result.text += '\nOpened ' + change.tab_id + '. Read with --tab ' + change.tab_id;
        }
      }
      if (new TextEncoder().encode(JSON.stringify(result)).length > 16 * 1024 * 1024 - 1024) {
        fail('policy_refused', 'Result exceeds the bridge limit. Request a smaller capture or batch.', 'breezer read-page');
      }
      s.changes = [];
      client.post({ ...response, result });
    } catch (error) { client.post({ ...response, error: failure(error, s) }); }
    finally {
      s.abort.signal.removeEventListener('abort', cancel);
      s.active = undefined;
      if (!s.stopped) s.touch();
    }
  }

  async function receive(source, message) {
    if (source !== port) return;
    const { type, connection, peer, session: name = 'default', token, id } = message;
    const post = value => { if (source === port) source.postMessage({ connection, ...value }); };
    if (type === 'agent.ready') { backoff = 250; return; }
    const current = connections.get(connection);
    if (type === 'agent.disconnect') return disconnect(current);
    if (type === 'agent.connect') {
      if (current) return;
      const program = peer?.program;
      // A CLI command is a new process each time, so its session is resumed with
      // the secret token issued at approval. The program and name must also match.
      // The helper's parent record can restrict resumption of a token, but
      // never establishes a durable grant by itself.
      const launcher = peer?.ancestry?.[1];
      const programKey = JSON.stringify(program?.id ? [program.kind, program.id] :
        [program?.kind, peer?.executable, launcher?.pid, launcher?.path]);
      const resumed = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? sessions.get('token:' + token) : undefined;
      const matches = resumed && !resumed.stopped && resumed.name === name &&
        resumed.programKey === programKey;
      if (message.resumeOnly && !matches) {
        post({ type: 'agent.connected', error: failure({ reason: 'stopped', message: 'Session already ended.' }) });
        return;
      }
      const key = matches ? 'token:' + token : program?.id ? JSON.stringify([program.kind, program.id, name]) : undefined;
      let s = key && sessions.get(key);
      const created = !s;
      if (!s) {
        const secret = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
        const keys = ['token:' + secret, ...(key ? [key] : [])];
        s = new Session(api, name, () => { for (const k of keys) sessions.delete(k); }, prompt, owner);
        s.token = secret;
        s.programKey = programKey;
        for (const k of keys) sessions.set(k, s);
        s.approval = authorize(s, peer).then(grant => {
          s.grant = grant;
          s.check();
          s.touch();
          if (grant.expires) s.expiry = setTimeout(() => s.stop('revoked'), grant.expires - Date.now());
          return grant;
        });
      }
      const client = { connection, session: s, post(value) { if (!client.disconnected) post(value); } };
      connections.set(connection, client);
      s.clients.add(client);
      try {
        const grant = await s.approval;
        s.check();
        client.granted = true;
        client.post({ type: 'agent.connected', grant, session: { name, token: s.token, created } });
      } catch (error) {
        s.stop();
        client.post({ type: 'agent.connected', error: failure(error) });
        disconnect(client);
      }
      return;
    }
    if (type !== 'agent.call') return;
    if (!current?.granted) {
      post({ type: 'agent.result', id, error: failure(Object.assign(new Error('No active connection.'), { reason: 'not_granted' })) });
      return;
    }
    const s = current.session;
    if (s.paused && !s.stopped) {
      post({ type: 'agent.result', id, error: failure(Object.assign(new Error('Waiting for the user to resume control.'), { reason: 'needs_human' })) });
      return;
    }
    s.queue = s.queue.then(() => execute(current, message)).catch(() => disconnect(current));
  }

  function close() {
    clearTimeout(retry);
    for (const s of sessions.values()) s.stop('stopped');
    sessions.clear();
    connections.clear();
    const previous = port;
    port = undefined;
    previous?.disconnect();
  }
  function reconnect() {
    if (!enabled) return;
    clearTimeout(retry);
    retry = setTimeout(open, backoff);
    backoff = Math.min(backoff * 2, 15000);
  }
  function open() {
    if (!enabled || port) return;
    try {
      const source = port = api.runtime.connectNative(host);
      source.onMessage.addListener(message => void receive(source, message));
      source.onDisconnect.addListener(() => {
        void api.runtime.lastError;
        if (source !== port) return;
        port = undefined;
        for (const client of connections.values()) disconnect(client);
        reconnect();
      });
      source.postMessage({ type: 'agent.hello', generation: crypto.randomUUID(), version: api.runtime.getManifest().version, profileId });
    } catch { close(); reconnect(); }
  }
  let profileId;
  async function configure() {
    const token = ++revision;
    const settings = await storage.get([CONTROL_ENABLED_KEY, AGENT_ENABLED, 'breezerAgentProfileId']);
    if (token !== revision) return;
    enabled = settings[CONTROL_ENABLED_KEY] !== false && settings[AGENT_ENABLED] === true;
    if (!enabled) return close();
    profileId = settings.breezerAgentProfileId || crypto.randomUUID();
    if (!settings.breezerAgentProfileId) await storage.set({ breezerAgentProfileId: profileId });
    if (token === revision) open();
  }
  api.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[GRANTS]) for (const s of sessions.values()) {
      if (s.grant && !changes[GRANTS].newValue?.some(g => g.id === s.grant.id)) s.stop('revoked');
    }
    if (changes[AGENT_ENABLED] || changes[CONTROL_ENABLED_KEY]) {
      if (changes[CONTROL_ENABLED_KEY]?.newValue === false || (changes[AGENT_ENABLED] && changes[AGENT_ENABLED].newValue !== true)) {
        enabled = false;
        revision++;
        close();
      } else void configure();
    }
  });
  void configure();
  // Chromium can set openerTabId to the foreground tab for a background
  // click. Only the navigation event identifies the actual source tab.
  api.webNavigation?.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId, url }) => {
    const s = owner(sourceTabId);
    if (!s || s.paused || !isWebURL(url) || owner(tabId)) return;
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab || tab.incognito || s.paused || s !== owner(sourceTabId) || owner(tabId)) return;
    if (tab.windowId !== s.windowId) return;
    await s.adopt(tab, s.tabs.get(sourceTabId).shared).catch(() => s.stop('stopped'));
  });
  api.tabs.onDetached?.addListener(id => {
    const session = owner(id);
    if (session) {
      session.removed(id);
      session.stop('stopped');
    }
  });
  api.tabs.onRemoved.addListener(id => owner(id)?.removed(id));
  api.tabs.onActivated.addListener(({ tabId, windowId }) => {
    for (const s of allSessions()) for (const tool of s.tabs.values()) {
      if (tool.tab.windowId === windowId) tool.tab.active = tool.tab.id === tabId;
    }
  });
  api.tabs.onUpdated.addListener((id, changes, tab) => {
    const s = owner(id);
    if (!s) return;
    const tool = s.tabs.get(id);
    tool.tab = tab;
    if (changes.url) s.changes.push({ type: 'navigated', tab_id: s.tabName(id), url: changes.url });
    if (changes.groupId !== undefined && s.group !== undefined && changes.groupId !== s.group && !tool.closing) {
      s.stop('stopped');
      return;
    }
    if (changes.status === 'complete' && isWebURL(tab.url)) void tool.ready().catch(() => s.stop('stopped'));
  });
  api.tabGroups?.onRemoved.addListener(group => {
    for (const s of allSessions()) if (s.group === group.id) s.stop('stopped');
  });
  return {
    startChat(windowId, onStop) {
      const s = new Session(api, 'chat', () => {
        chats.delete(s);
        onStop();
      }, prompt, owner);
      s.windowId = windowId;
      s.chat = true;
      s.grant = { program: { name: 'Breezer AI' } };
      chats.add(s);
      s.touch();
      const enqueue = work => {
        const next = s.queue.then(() => { s.check(); return work(); });
        s.queue = next.catch(() => {});
        return next;
      };
      let shown;
      return {
        stop: () => { s.stop(); return s.cleanup; },
        preview: () => enqueue(async () => {
          const tool = s.tabs.get(shown) || s.tabs.get(s.current);
          if (!tool?.session || tool.dialog || !isWebURL(tool.tab.url)) return;
          const frame = await tool.preview(tool.session);
          if (!frame) return;
          const tabs = [...s.tabs.values()].map((item, index) => ({
            number: index + 1, title: item.tab.title?.slice(0, 100),
            site: isWebURL(item.tab.url) ? new URL(item.tab.url).host : 'Loading…',
            selected: item === tool,
          }));
          return { ...frame, tabs };
        }),
        execute(name, params) {
          const method = name.slice(6).replaceAll('_', '-');
          if (!name.startsWith('agent_') || !chatMethods.has(method) ||
              (method === 'new-tab' && (params.foreground || !params.url))) {
            throw Error('Choose an agent tab tool and an HTTP(S) URL for each new tab.');
          }
          return enqueue(async () => {
            s.touch();
            s.sent = false;
            try {
              const result = await s.run(method, params);
              s.check();
              shown = s.target ?? s.current;
              if (s.changes.length) {
                result.browser_state = { tabs: s.inventory(), state_changes: s.changes };
                s.changes = [];
              }
              if (method === 'screenshot') return { screenshot: 'data:image/png;base64,' + result.data.base64 };
              return result;
            } catch (error) {
              const { message, data } = failure(error, s);
              const recovery = data.effect === 'unknown' ? 'Inspect the page before retrying.' :
                s.current ? 'Call agent_read_page for fresh refs.' : 'Call agent_new_tab to begin.';
              return { ok: false, error: message, ...data, recovery };
            }
          });
        },
      };
    },
    debuggerEvent(source, method, params) {
      const s = owner(source.tabId);
      if (!s) return;
      const tool = s.tabs.get(source.tabId);
      if (method === 'Page.downloadWillBegin') {
        s.changes.push({ type: 'download_started', tab_id: s.tabName(source.tabId), id: params.guid });
      } else if (method === 'Page.downloadProgress' && params.state !== 'inProgress') {
        s.changes.push({ type: params.state === 'completed' ? 'download_completed' : 'download_failed', tab_id: s.tabName(source.tabId), id: params.guid });
      }
      if (method === 'Page.javascriptDialogOpening') {
        tool.dialog = params;
        s.changes.push({ type: 'dialog_opened', tab_id: s.tabName(source.tabId) });
        for (const interrupt of tool.dialogWaiters) interrupt();
      }
      if (method === 'Page.javascriptDialogClosed') tool.dialog = undefined;
      tool.debuggerEvent(source, method, params);
    },
    detached({ tabId }) {
      const s = owner(tabId);
      if (s && !s.tabs.get(tabId).closing) s.stop('stopped');
    },
  };
}
