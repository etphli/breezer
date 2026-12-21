// This function runs in Chrome's isolated world, never in the page's JavaScript world.
export function pageContext(operation, args = {}) {
  const key = '__breezerAIContext';
  const token = () => crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint32Array(4))].map(value => value.toString(16)).join('-');
  const state = globalThis[key] ||= { documentId: token(), targets: new Map(), stoppedSessions: new Set() };
  // Both debugger functions are serialized independently. Keep the field
  // checks identical for the page reader, input guards and screenshot masks.
  const sensitive = el => {
    if (el.matches('input[type="password"],input[type="hidden"],[autocomplete*="password" i],[autocomplete*="cc-" i],[autocomplete*="one-time-code" i]')) return true;
    const pattern = /passw|passcode|secret|token|credit.?card|card.?(?:number|expiry|holder|security)|cvv|cvc|otp|verification.?code|one.?time.?code|security.?code/i;
    if (pattern.test((el.getAttribute('name') || '') + ' ' + (el.id || ''))) return true;
    if (!el.matches('input,textarea,select,[contenteditable],[role=textbox]')) return false;
    if (pattern.test([el.ariaLabel, el.placeholder, el.title].join(' '))) return true;
    for (const label of el.labels || []) if (pattern.test(label.textContent)) return true;
    return !!el.getAttribute('aria-labelledby')?.split(/\s+/).some(id => pattern.test(el.getRootNode().getElementById(id)?.textContent || ''));
  };
  const visible = el => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return el.isConnected && rect.width > 0 && rect.height > 0 && style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity) !== 0 && (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  };
  // Input at an embedded frame lands in a document this world cannot inspect.
  const frameElement = el => Boolean(el?.matches('iframe,frame,object,embed'));
  const docsPage = location.origin === 'https://docs.google.com' && /^\/document\/(?:u\/\d+\/)?d\/[^/]+\/edit(?:\/|$)/.test(location.pathname);
  const docsEditor = el => docsPage && el?.matches('.kix-appview-editor') && visible(el) && el.querySelector('canvas');
  const clearEditor = () => {
    state.editor?.document.removeEventListener('keydown', state.escape, true);
    state.editor = undefined;
  };
  const editorFocus = () => {
    const binding = state.editor;
    if (!binding || binding.url !== location.href || !docsEditor(binding.root) || !binding.frame.isConnected || document.activeElement !== binding.frame || binding.frame.contentDocument !== binding.document || binding.document.activeElement !== binding.target || !binding.target.isConnected) throw new Error('The document editor changed or lost focus. Click it again from a new snapshot.');
    if (sensitive(binding.frame)) throw new Error('Breezer cannot enter passwords or secret fields.');
    for (let el = binding.target; el; el = el.parentElement) {
      if (sensitive(el)) throw new Error('Breezer cannot enter passwords or secret fields.');
    }
    if (!binding.target.isContentEditable && !binding.target.matches('textarea:not([readonly]):not([disabled]),input:not([readonly]):not([disabled])')) throw new Error('Choose an editable field.');
    return { focusId: binding.id };
  };
  const bindFocusedEditor = root => {
    const frame = document.activeElement;
    // Bind only the focused, same-origin input for the recognized document editor.
    if (!frame?.matches('iframe.docs-texteventtarget-iframe')) return null;
    const doc = frame.contentDocument;
    const target = doc?.activeElement;
    if (!target) return null;
    state.editor = { id: token(), url: location.href, root, frame, document: doc, target };
    try {
      const result = editorFocus();
      doc.addEventListener('keydown', state.escape, true);
      return result;
    } catch (error) { clearEditor(); throw error; }
  };
  const removeOverlay = () => {
    clearEditor();
    state.overlay?.remove();
    state.mask?.remove();
    document.removeEventListener('keydown', state.escape, true);
    document.removeEventListener('pointerdown', state.press, true);
    state.press = undefined;
    for (const doc of state.frameDocuments || []) doc.removeEventListener('keydown', state.escape, true);
    state.frameDocuments = undefined;
    state.overlay = state.status = state.pointer = state.escape = state.sessionId = undefined;
  };
  if (operation === 'screenshot-mask-stop') {
    state.mask?.remove();
    state.mask = undefined;
    return { ok: true };
  }
  // What the redaction mask must cover: null when a protected field sits in the
  // top layer, which paints above the mask.
  const maskTargets = () => {
    const rects = [];
    const roots = [document];
    if (args.agent) {
      for (const root of roots) {
        if (root.querySelector('dialog:modal,:popover-open,:fullscreen')) return null;
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }
    for (const root of roots) for (const el of root.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],iframe,frame')) {
      if ((!sensitive(el) && !el.matches('iframe,frame')) || !visible(el)) continue;
      try { if (el.closest('dialog:modal,:popover-open,:fullscreen')) return null; } catch { return null; }
      const rect = el.getBoundingClientRect();
      // A full-page capture changes the viewport. Fixed masks cannot
      // reliably track reflowing protected fields during that transition.
      if (args.agent && args.full) return null;
      rects.push([rect.left, rect.top, rect.width, rect.height]);
    }
    return rects;
  };
  if (operation === 'screenshot-mask-check') {
    // A field that moved or entered the top layer during capture is not covered.
    const rects = maskTargets();
    return { ok: Boolean(state.mask?.isConnected) && rects !== null && JSON.stringify(rects) === state.maskRects };
  }
  if (operation === 'screenshot-mask') {
    state.mask?.remove();
    const host = document.createElement('div');
    host.dataset.breezerAi = 'redaction';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none';
    const shadow = host.attachShadow({ mode: 'closed' });
    const rects = maskTargets();
    if (rects === null) return { ok: false, reason: 'top-layer' };
    for (const [left, top, width, height] of rects) {
      const mask = document.createElement('div');
      mask.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${width}px;height:${height}px;background:#172033;border-radius:3px`;
      shadow.append(mask);
    }
    state.maskRects = JSON.stringify(rects);
    state.mask = host;
    document.documentElement.append(host);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({ ok: true }), 250);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve({ ok: true }); }));
    });
  }
  if (operation === 'overlay-stop') {
    state.stoppedSessions.add(args.sessionId);
    if (state.stoppedSessions.size > 30) state.stoppedSessions.delete(state.stoppedSessions.values().next().value);
    if (globalThis.__breezerAIBoot?.sessionId === args.sessionId) {
      globalThis.__breezerAIBoot.observer?.disconnect();
      globalThis.__breezerAIBoot = undefined;
    }
    if (!args.sessionId || state.sessionId === args.sessionId) removeOverlay();
    return { ok: true };
  }
  if (operation === 'overlay-start') {
    if (state.stoppedSessions.has(args.sessionId)) throw new Error('Browser control stopped.');
    removeOverlay();
    const host = document.createElement('div');
    host.dataset.breezerAi = 'control';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    const shadow = host.attachShadow({ mode: 'closed' });
    // The wave is pre-rendered SVG tiles. Only transform and opacity animate, so the
    // compositor moves the layers without page layout or repaint. Every layer ignores input.
    const band = 22;
    const tile = 480;
    const svg = (sides, crest, light, deep) => sides.map(([name, width, height, transform]) => `.${name}>.${crest}{background-image:url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="${band}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${deep}" stop-opacity=".9"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></linearGradient></defs><path transform="${transform}" fill="url(#g)" d="${crest === 'a' ? `M0 0H${tile}V7C${tile * .75} 7 ${tile * .75} 19 ${tile / 2} 19S${tile / 4} 7 0 7Z` : `M0 0H${tile}V13C${tile * .75} 13 ${tile * .75} 5 ${tile / 2} 5S${tile / 4} 13 0 13Z`}"/></svg>`)}")}`).join('');
    const sides = [['top', tile, band, ''], ['right', band, tile, `translate(${band} 0) rotate(90)`], ['bottom', tile, band, `translate(0 ${band}) scale(1 -1)`], ['left', band, tile, 'matrix(0 1 1 0 0 0)']];
    shadow.innerHTML = `<style>:host{all:initial}
      .frame{position:fixed;inset:0;pointer-events:none;animation:enter .32s ease-out both}
      .rim{position:fixed;inset:0;border:2px solid #2f8bff;pointer-events:none}
      .waves{position:fixed;inset:0;pointer-events:none;animation:breathe 3.6s ease-in-out infinite alternate}
      .side{position:fixed;overflow:hidden;pointer-events:none}
      .top{top:0;left:0;right:0;height:${band}px}.bottom{bottom:0;left:0;right:0;height:${band}px}
      .left{top:0;bottom:0;left:0;width:${band}px}.right{top:0;bottom:0;right:0;width:${band}px}
      .flow{position:absolute;will-change:transform;animation:var(--motion) var(--speed) linear infinite}
      .top>.flow,.bottom>.flow{top:0;bottom:0;left:-${tile}px;width:calc(100% + ${tile * 2}px);background-repeat:repeat-x}
      .left>.flow,.right>.flow{left:0;right:0;top:-${tile}px;height:calc(100% + ${tile * 2}px);background-repeat:repeat-y}
      .top>.flow{--motion:east}.right>.flow{--motion:south}.bottom>.flow{--motion:west}.left>.flow{--motion:north}
      .a{--speed:7s}.b{--speed:11s;opacity:.7}
      ${svg(sides, 'a', '#7cc8ff', '#1f6fff')}${svg(sides, 'b', '#a6dcff', '#48a7ff')}
      @keyframes east{to{transform:translateX(${tile}px)}}@keyframes west{to{transform:translateX(-${tile}px)}}
      @keyframes south{to{transform:translateY(${tile}px)}}@keyframes north{to{transform:translateY(-${tile}px)}}
      @keyframes breathe{from{opacity:.72}to{opacity:1}}@keyframes enter{from{opacity:0}}
      .status{position:fixed;top:14px;left:50%;transform:translateX(-50%);display:flex;gap:12px;align-items:center;padding:8px 8px 8px 14px;border-radius:12px;background:#0b2a52;color:#fff;font:13px system-ui;box-shadow:0 4px 20px #0005;pointer-events:auto}
      kbd{font:600 11px system-ui;padding:2px 6px;border-radius:5px;background:#ffffff26}
      button{background:#fff;color:#0b2a52;border:0;border-radius:7px;padding:6px 12px;font:600 12px system-ui;cursor:pointer}
      button:focus-visible{outline:2px solid #7cc8ff;outline-offset:2px}
      .pointer{position:fixed;left:0;top:0;display:flex;align-items:flex-start;pointer-events:none;transform:translate(24px,64px);transition:transform .18s cubic-bezier(.2,.8,.2,1);filter:drop-shadow(0 1px 2px #0004)}
      .pointer svg{width:28px;height:32px;flex:none;overflow:visible}
      .pointer path{fill:#18191b;stroke:#fff;stroke-width:2;stroke-linejoin:round}
      .pointer span{max-width:160px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:22px 0 0 -7px;padding:4px 9px;border-radius:5px 12px 12px 12px;background:#18191b;color:#fff;font:550 11px system-ui;border:1px solid #ffffff80}
      .pulse{position:fixed;pointer-events:none;width:26px;height:26px;border-radius:50%;box-sizing:border-box;border:2px solid #191919;box-shadow:0 0 0 1px #fff,inset 0 0 0 1px #fff;opacity:0}
      @media(prefers-reduced-motion:reduce){.frame,.waves,.flow{animation:none}.pointer{transition:none}}
      </style><div class="frame"><div class="waves">${sides.map(([name]) => `<div class="side ${name}"><i class="flow b"></i><i class="flow a"></i></div>`).join('')}</div><div class="rim"></div></div><div class="status" role="status"><span>Breezer is controlling this tab</span><kbd>Esc</kbd><button type="button">Stop</button></div><div class="pulse"></div><div class="pointer"><svg viewBox="0 0 28 32" aria-hidden="true"><path d="M3 2 24 17Q25 18 23 18L15 19 19 27Q19.5 28 18 29L16 30Q15 30.5 14 29L10 21 4 27Q3 28 3 26Z"/></svg><span>Breezer</span></div>`;
    if (args.compact) {
      shadow.querySelector('.frame').remove();
      shadow.querySelector('.status').style.cssText = 'border-radius:24px;background:#222;color:#fff;box-shadow:0 2px 10px #0002';
      shadow.querySelector('button').style.cssText = 'border-radius:18px;color:#222';
      shadow.querySelector('.pointer span').style.display = 'none';
    }
    if (args.label) {
      shadow.querySelector('.status span').textContent = args.label + ' is controlling this tab';
      shadow.querySelector('.pointer span').textContent = args.label;
    }
    const stop = () => {
      const sessionId = state.sessionId;
      removeOverlay();
      if (typeof globalThis.__breezerAIStop === 'function') globalThis.__breezerAIStop(JSON.stringify({ sessionId }));
      else chrome.runtime.sendMessage({ type: 'stop-control', sessionId }).catch(() => {});
    };
    shadow.querySelector('button').addEventListener('click', stop);
    state.escape = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); stop(); }
    };
    state.overlay = host;
    state.status = shadow.querySelector('.status');
    state.pointer = shadow.querySelector('.pointer');
    state.sessionId = args.sessionId;
    document.addEventListener('keydown', state.escape, true);
    const pulse = shadow.querySelector('.pulse');
    state.press = event => {
      if (!event.isTrusted || event.target === host || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      pulse.style.left = (event.clientX - 13) + 'px';
      pulse.style.top = (event.clientY - 13) + 'px';
      pulse.animate([{ transform: 'scale(.55)', opacity: .9 }, { transform: 'scale(1.8)', opacity: 0 }],
        { duration: 520, easing: 'ease-out' });
    };
    document.addEventListener('pointerdown', state.press, true);
    if (args.label) {
      state.frameDocuments = [];
      for (const frame of document.querySelectorAll('iframe')) {
        if (!frame.contentDocument) continue;
        frame.contentDocument.addEventListener('keydown', state.escape, true);
        state.frameDocuments.push(frame.contentDocument);
      }
    }
    document.documentElement.append(host);
    return { ok: true };
  }
  if (operation === 'pointer') {
    if (state.sessionId !== args.sessionId || !state.pointer || !state.overlay?.isConnected || !visible(state.overlay)) throw new Error('The browser control indicator was removed. Browser control stopped.');
    // The arrow tip sits at (3, 2) in its SVG.
    state.pointer.style.transform = `translate(${Math.round(args.x - 3)}px,${Math.round(args.y - 2)}px)`;
    return { ok: true };
  }
  if (operation === 'control-check') {
    if (state.sessionId !== args.sessionId || !state.overlay?.isConnected || !visible(state.overlay)) throw new Error('The browser control indicator was removed. Browser control stopped.');
    return { ok: true };
  }
  if (operation === 'bind-editor') {
    const el = args.elementId ? state.targets.get(args.elementId)?.deref() : document.elementFromPoint(args.x, args.y)?.closest('.kix-appview-editor');
    clearEditor();
    if (docsEditor(el)) bindFocusedEditor(el);
    return { ok: true };
  }
  if (operation === 'editor-focus') {
    const editor = state.targets.get(args.elementId)?.deref();
    if (!docsEditor(editor) || (state.editor && editor !== state.editor.root)) throw new Error('Choose the document editor from the latest snapshot.');
    const focus = state.editor ? editorFocus() : bindFocusedEditor(editor);
    if (!focus) throw new Error('Click the document editor to place the cursor before inserting text.');
    return focus;
  }
  if (operation === 'scroll-point') {
    const points = Number.isFinite(args.x) && Number.isFinite(args.y) ? [[args.x, args.y]]
      : [[120, 120], [innerWidth / 2, innerHeight / 2], [40, innerHeight - 40], [innerWidth - 40, innerHeight / 2]];
    for (const [x, y] of points) {
      const point = { x: Math.floor(x), y: Math.floor(y) };
      if (point.x < 0 || point.y < 0 || point.x >= innerWidth || point.y >= innerHeight) continue;
      const hit = document.elementFromPoint(point.x, point.y);
      if (hit && !frameElement(hit) && !hit.closest('[data-breezer-ai]')) return point;
    }
    throw new Error('Embedded content covers the page. Use a key such as PageDown to scroll.');
  }
  if (operation === 'resolve-point') {
    const { x, y } = args;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw new Error('Choose coordinates inside the current viewport in CSS pixels.');
    const hit = document.elementFromPoint(x, y);
    // Docs uses a hit layer above its painted canvas. Only the recognized editor
    // on an HTTPS document edit URL can use that layer as a coordinate target.
    const editor = hit?.closest('.kix-appview-editor');
    if (!hit || frameElement(hit) || (hit.tagName !== 'CANVAS' && !docsEditor(editor)) || !visible(hit) || sensitive(hit) || hit.closest('[data-breezer-ai],input,textarea,[contenteditable]')) throw new Error('Coordinate input requires a visible, uncovered canvas in the main page. Use element IDs for other controls.');
    return { x, y };
  }
  if (operation === 'snapshot') {
    state.targets.clear();
    const snapshotId = token();
    const elements = [];
    const editorRoot = docsPage && document.querySelector('.kix-appview-editor');
    const candidates = document.querySelectorAll('a[href],button,input,textarea,select,canvas,[role="button"],[role="link"],[contenteditable="true"],[tabindex]');
    for (let index = editorRoot ? -1 : 0; index < candidates.length && elements.length < 180; index++) {
      const el = index < 0 ? editorRoot : candidates[index];
      if (index >= 0 && el === editorRoot) continue;
      if (frameElement(el) || !visible(el) || sensitive(el) || el.closest('[data-breezer-ai]')) continue;
      const editor = el.closest('.kix-appview-editor');
      if (editor && docsEditor(editor) && el !== editor) continue;
      if (el.matches('.kix-appview-editor') && !docsEditor(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
      const id = `${state.documentId}:${snapshotId}:${elements.length + 1}`;
      state.targets.set(id, new WeakRef(el));
      const label = el.getAttribute('aria-label') || (docsEditor(el) ? 'Document editor' : '') || el.labels?.[0]?.innerText || el.getAttribute('placeholder') || (el.matches('input,textarea,[contenteditable="true"]') ? '' : el.innerText) || el.getAttribute('title') || '';
      elements.push({ id, tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || el.tagName.toLowerCase(), label: label.slice(0, 180), type: docsEditor(el) ? 'canvas-editor' : el.getAttribute('type') || undefined, x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    }
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const text = [];
    const textLimit = 18000;
    let length = 0;
    let nodes = 0;
    let lastParent;
    let eligible;
    while (walker.nextNode() && length < textLimit && nodes++ < 20000) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (parent !== lastParent) { lastParent = parent; eligible = undefined; }
      // Bound the early scan so large excluded text stays unread.
      const content = node.length <= 256 ? node.textContent : null;
      if (content !== null && !/\S/.test(content)) continue;
      // These synchronous isolated-world DOM reads cannot run page callbacks.
      if (eligible === undefined) eligible = !!parent && !parent.closest('script,style,noscript,input,textarea,select,[contenteditable],[data-breezer-ai],[hidden],[aria-hidden="true"]') && visible(parent);
      if (!eligible) continue;
      const raw = content ?? node.textContent;
      // A trimmed prefix that fills the budget cannot change when more text
      // follows. If whitespace collapsed too far, normalize the whole node.
      const end = 2 * textLimit;
      let value = (raw.length > end ? raw.slice(0, end) : raw).replace(/\s+/g, ' ').trim();
      if (raw.length > end && length + value.length < textLimit) {
        value = raw.replace(/\s+/g, ' ').trim();
      }
      if (value) { text.push(value); length += value.length; }
    }
    return { url: location.href, title: document.title, text: text.join(' ').slice(0, textLimit), viewport: { width: innerWidth, height: innerHeight }, elements };
  }
  if (operation === 'resolve') {
    const el = state.targets.get(args.elementId)?.deref();
    if (!el || !visible(el)) throw new Error('This element changed. Take a new snapshot.');
    if (sensitive(el)) throw new Error('Breezer cannot enter passwords or secret fields.');
    if (args.typing && !(el.matches('input:not([readonly]):not([disabled]),textarea:not([readonly]):not([disabled]),[contenteditable="true"]'))) throw new Error('Choose an editable field.');
    const rect = el.getBoundingClientRect();
    if (docsEditor(el)) {
      // The editor root also covers the gutter. Position clicks on a visible page.
      for (const canvas of el.querySelectorAll('canvas')) {
        const page = canvas.getBoundingClientRect();
        const left = Math.max(0, rect.left, page.left);
        const top = Math.max(0, rect.top, page.top);
        const right = Math.min(innerWidth, rect.right, page.right);
        const bottom = Math.min(innerHeight, rect.bottom, page.bottom);
        if (right <= left || bottom <= top || !visible(canvas)) continue;
        const x = (left + right) / 2;
        const y = (top + bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit) && !frameElement(hit) && !hit.closest('[data-breezer-ai],input,textarea,select,button,[contenteditable],[role="button"],[role="menuitem"]') && !sensitive(hit)) return { x, y };
      }
      throw new Error('No document page is visible to click. Scroll to the page or place the cursor yourself.');
    }
    const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2));
    const y = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2));
    const hit = document.elementFromPoint(x, y);
    if (!(hit === el || el.contains(hit))) throw new Error('This element is covered or outside the visible page.');
    if (frameElement(hit)) throw new Error('This element is inside an embedded frame. Browser control works only in the main page.');
    return { x, y };
  }
  if (operation === 'check-focus' || operation === 'select-content') {
    const frameFocused = document.activeElement?.matches('iframe,frame');
    if (frameFocused && !state.editor && !args.focusId && !args.elementId && operation === 'check-focus' && docsPage) {
      const editor = document.querySelector('.kix-appview-editor');
      const focus = docsEditor(editor) && bindFocusedEditor(editor);
      if (focus) return focus;
    }
    if (state.editor || args.focusId || frameFocused) {
      const result = editorFocus();
      if (args.focusId && args.focusId !== result.focusId) throw new Error('The document editor changed. Take a new snapshot.');
      return result;
    }
    if (document.activeElement && sensitive(document.activeElement)) throw new Error('Breezer cannot enter passwords or secret fields.');
    if (args.elementId) {
      const target = state.targets.get(args.elementId)?.deref();
      if (!target || !visible(target) || !(document.activeElement === target || target.contains(document.activeElement))) throw new Error('The selected field lost focus. Take a new snapshot.');
      if (sensitive(target)) throw new Error('Breezer cannot enter passwords or secret fields.');
      if (operation === 'select-content') {
        if (target.matches('input,textarea')) {
          target.select();
          if (target.value && target.selectionStart === null) throw new Error('This input type does not allow replacing its text.');
        } else if (target.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(target);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } else throw new Error('Choose an editable field.');
      }
    }
    return { ok: true };
  }
  throw new Error('Unsupported page operation.');
}
