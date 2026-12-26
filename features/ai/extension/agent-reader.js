// Serialized into the debugger's isolated world. Keep all dependencies local.
export async function agentReader(method, p = {}) {
  const nonce = () => [...crypto.getRandomValues(new Uint32Array(2))].map(n => n.toString(16).padStart(8, '0')).join('');
  const state = globalThis.__breezerAgentReader ??= {
    ids: new WeakMap(), refs: new Map(), next: p.start || 1, generation: nonce(),
  };
  const result = value => ({ generation: state.generation, ...value });
  const error = (code, message = code) => result({ error: code, message });
  const id = el => {
    if (!state.ids.has(el)) state.ids.set(el, state.next++);
    return state.ids.get(el);
  };
  const remember = el => {
    const number = id(el);
    if (!state.refs.has(number)) {
      // A detached element can come back. Drop its entry only after GC.
      state.collected ??= new FinalizationRegistry(state.refs.delete.bind(state.refs));
      state.collected.register(el, number);
      state.refs.set(number, new WeakRef(el));
    }
    return number;
  };
  const ref = Number(p.ref?.replace(/^(ref_|@?e)/, ''));
  const target = state.refs.get(ref)?.deref();
  const parent = el => el.parentElement || el.getRootNode().host || el.ownerDocument.defaultView?.frameElement;
  const attached = el => {
    while (el?.isConnected) {
      if (el.ownerDocument === document) return true;
      el = el.ownerDocument.defaultView?.frameElement;
    }
    return false;
  };
  if (p.ref && !state.refs.has(ref)) return error('stale_ref', 'ref_' + ref + ' is not on this page. Read the page again for current refs.');
  if (p.ref && !attached(target)) return error('stale_ref', 'ref_' + ref + ' was removed from the page. Read the page again for current refs.');
  // Same rule as pageContext, including for labels and editable descendants.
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
  const protectedField = el => {
    for (; el; el = parent(el)) {
      if (sensitive(el) || el.matches('input[type=file],object,embed,frame') ||
          (el.control && sensitive(el.control)) || (el.matches('iframe') && !el.contentDocument)) return true;
    }
    return false;
  };
  const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[aria-hidden=true]') && el.getBoundingClientRect().width && el.getBoundingClientRect().height;
  const human = () => error('needs_human', 'Protected field or embedded content requires a person.');
  if (target && protectedField(target)) return human();

  if (method === 'download-text') {
    if (!target?.matches('a[download][href]') || !visible(target)) return error('not_actionable', 'Choose a visible download link.');
    const url = new URL(target.href);
    if (url.origin !== location.origin || url.username || url.password || !/^https?:$/.test(url.protocol))
      return error('policy_refused', 'Choose a same-origin HTTP(S) download.');
    // Read a small public attachment into memory. Never open files on disk,
    // forward credentials, follow a redirect, or return response headers.
    let reader;
    try {
      const response = await fetch(url, { credentials: 'omit', redirect: 'error', mode: 'same-origin',
        referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(10000) });
      reader = response.body?.getReader();
      if (!reader || !response.ok || !/^attachment(?:;|$)/i.test(response.headers.get('Content-Disposition') || '') ||
          !/^(?:text\/(?:plain|csv|tab-separated-values)(?:;.*)?)?$/i.test(response.headers.get('Content-Type') || ''))
        return error('policy_refused', 'Expected a public plain-text or CSV attachment.');
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let text = '', size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 65536) return error('policy_refused', 'Text attachment exceeds 64 KiB.');
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return error('policy_refused', 'Expected a text attachment.');
      return result({ text: 'Untrusted attachment (' + size + ' bytes) ' + JSON.stringify(text) });
    } catch {
      return error('policy_refused', 'Could not download a public UTF-8 text attachment.');
    } finally { await reader?.cancel().catch(() => {}); }
  }

  function deepest(focus, x, y) {
    let root = document, el;
    while (root) {
      const next = focus ? root.activeElement : root.elementFromPoint(x, y);
      if (!next || next === el) break;
      el = next;
      root = el.shadowRoot || el.contentDocument;
      if (el.contentDocument) {
        const box = el.getBoundingClientRect();
        x -= box.left + el.clientLeft;
        y -= box.top + el.clientTop;
      }
    }
    return el;
  }
  if (method === 'focus') {
    const el = deepest(true);
    if (!el || protectedField(el)) return human();
    if (target && el !== target) return error('not_actionable', 'The field lost focus.');
    if (p.typing) {
      if (el.readOnly || el.disabled || !(el.isContentEditable || el.matches('input,textarea'))) return error('not_actionable');
      if (p.select) {
        if (el.isContentEditable) el.ownerDocument.getSelection().selectAllChildren(el);
        else el.select();
      }
    }
    return result({ ref: 'ref_' + id(el) });
  }
  function box(el) {
    const { x, y, width, height } = el.getBoundingClientRect();
    const rect = { x, y, width, height };
    for (let frame = el.ownerDocument.defaultView.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) {
      const b = frame.getBoundingClientRect();
      rect.x += b.left + frame.clientLeft;
      rect.y += b.top + frame.clientTop;
    }
    return rect;
  }
  const controls = 'button,a[href],select,input,textarea,summary,[contenteditable=true],[tabindex],[draggable=true],[role]';
  const interactive = controls + ',h1,h2,h3,h4,h5,h6,output';
  let textWork = 4800;
  if (method === 'by-name') {
    let match, work = 0;
    for (const [el] of walk(document.body || document.documentElement)) {
      if (++work > 10000 || textWork < 0) return error('policy_refused', 'Page too large for a unique match. Use a ref.');
      if (el.nodeType !== 1 || !el.matches(controls) || !visible(el) || protectedField(el)) continue;
      if (label(el) !== p.name) continue;
      if (match) return error('invalid_params', 'Several controls have this name. Choose a ref.');
      match = el;
    }
    if (!match || textWork < 0) return error('not_actionable', 'No unique control with this name.');
    return result({ ref: 'ref_' + remember(match) });
  }
  if (method === 'resolve' || method === 'verify' || method === 'select') {
    let { x, y } = p;
    let rect;
    if (target) {
      if (!visible(target) || target.matches(':disabled,[aria-disabled=true]')) return error('not_actionable');
      if (method === 'resolve') {
        if (p.scroll) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const before = box(target);
        // Chromium can suspend animation frames in background tabs. In that
        // case sample layout again on a timer, with the same hit and ref checks.
        await new Promise(resolve => {
          let frame;
          const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(); }, 100);
          frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
          });
        });
        if (!attached(target)) return error('stale_ref');
        if (!visible(target) || JSON.stringify(before) !== JSON.stringify(box(target))) return error('not_actionable', 'Element moved.');
      }
      rect = box(target);
      if (p.name && label(target) !== p.name) return error('stale_ref', 'Control name changed.');
      const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
      if (x !== undefined && (x !== cx || y !== cy)) return error('not_actionable', 'Element moved.');
      x = cx;
      y = cy;
    }
    x ??= innerWidth / 2;
    y ??= innerHeight / 2;
    let hit = deepest(false, x, y);
    // Only move our own Stop banner, only for an explicit element, and
    // always repeat the hit test. Leave a user's hovered/focused Stop alone.
    const control = globalThis.__breezerAIContext;
    if (hit && hit === control?.overlay && target && method === 'resolve' &&
        control.status && !control.status.matches(':hover,:focus-within')) {
      const above = y > innerHeight / 2;
      control.status.style.top = above ? '14px' : 'auto';
      control.status.style.bottom = above ? 'auto' : '14px';
      hit = deepest(false, x, y);
    }
    if (hit && hit === control?.overlay) return error('obscured', 'The Stop control is here.');
    if (!hit) return error('not_actionable', 'Outside viewport.');
    if (protectedField(hit)) return human();
    if (hit.closest(':disabled,[aria-disabled=true]')) return error('not_actionable');
    if (target) {
      let ancestor = hit;
      while (ancestor && ancestor !== target) ancestor = parent(ancestor);
      if (!ancestor) return error('obscured', 'Obscured by ' + hit.localName + (hit.id ? '#' + hit.id.slice(0, 80) : ''));
    }
    if (method === 'select') {
      const values = [p.value].flat().map(String);
      if (!target.matches('select') || (!target.multiple && values.length !== 1)) return error('invalid_params');
      const options = Array.from(target.options);
      const selected = values.map(value => options.find(o => o.value === value) || options.find(o => o.label === value));
      if (selected.some(o => !o || o.matches(':disabled'))) return error('not_actionable');
      for (const option of options) option.selected = selected.includes(option);
      for (const type of ['input', 'change']) target.dispatchEvent(new Event(type, { bubbles: true }));
    }
    const editable = target && !target.readOnly && (target.isContentEditable ||
      target.matches('textarea,input:not([type=button],[type=submit],[type=reset],[type=image],[type=radio],[type=checkbox])'));
    return result({ x, y, rect, editable, checked: target?.checked, tag: target?.localName, type: target?.type });
  }

  // Suspend the actual traversal, including shadow/frame boundaries, at the
  // work limit. A cursor continues without rescanning the preceding nodes.
  const plain = method === 'get-page-text';
  const all = p.filter === 'all';
  function* walk(root, depth = 0) {
    const stack = [[root, depth, false]];
    while (stack.length) {
      const [el, level, siblings] = stack.pop();
      if (siblings && el.nextSibling) stack.push([el.nextSibling, level, true]);
      yield [el, level];
      if (level >= (p.depth ?? Infinity)) continue;
      if (el.nodeType === 1 && (sensitive(el) || el.matches('script,style,noscript,[aria-hidden=true],[data-breezer-ai]') ||
          (el.matches('iframe') && !visible(el)))) continue;
      const child = el.shadowRoot || el.contentDocument?.body || el.firstChild;
      if (child) stack.push([child, level + 1, child === el.firstChild]);
    }
  }
  // Avoid reading an entire container through innerText, which can include
  // protected descendants and defeats the traversal limit on deep pages.
  function safeText(el) {
    if (!el || sensitive(el)) return '';
    if (!el.childElementCount) return el.innerText || '';
    let text = '';
    for (const [node] of walk(el)) {
      if (--textWork < 0 || text.length > 1024) return text.slice(0, 1024);
      if (node.nodeType === 3 && node.parentElement && visible(node.parentElement)) text += node.data;
    }
    return text;
  }
  function label(el) {
    const labelled = el.getAttribute('aria-labelledby')?.split(/\s+/).map(key => safeText(el.getRootNode().getElementById(key))).join(' ');
    return (labelled || el.ariaLabel || safeText(el.labels?.[0]) || el.alt ||
      (el.localName !== 'select' && safeText(el)) || el.placeholder || el.title || el.name || '').trim().replace(/\s+/g, ' ');
  }
  if (method === 'table') {
    let index = p.index ?? 1, work = 0, size = 0;
    const limit = () => error('policy_refused', 'Table exceeds the reading limit.');
    for (const [el] of walk(document.body || document.documentElement)) {
      if (++work > 20000) return limit();
      if (el.nodeType !== 1 || !el.matches('table') || !visible(el) || protectedField(el) || --index) continue;
      const rows = [];
      for (const row of el.rows) {
        if (++work > 20000 || rows.length >= 500) return limit();
        if (!visible(row)) continue;
        const values = [];
        for (const cell of row.cells) {
          if (++work > 20000 || values.length >= 100) return limit();
          if (!visible(cell)) continue;
          const value = protectedField(cell) ? '' : safeText(cell).trim();
          size += value.length;
          if (size > 65536 || textWork < 0 || value.length >= 1024) return limit();
          values.push(value);
        }
        if (values.length) rows.push(values);
      }
      const quote = value => '"' + (/^[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
      const text = p.csv ? rows.map(row => row.map(quote).join(',')).join('\r\n') : JSON.stringify(rows);
      return result({ text, data: { rows } });
    }
    return error('not_actionable', 'No visible table at that index.');
  }
  function describe(el) {
    const role = el.role || ({ a: 'link', textarea: 'textbox', select: 'combobox', summary: 'button' })[el.localName] ||
      (/^h\d$/.test(el.localName) ? 'heading' : el.localName === 'input' ?
        ({ submit: 'button', button: 'button', checkbox: 'checkbox', radio: 'radio', number: 'spinbutton' }[el.type] || 'textbox') : el.localName);
    const name = label(el);
    const number = remember(el);
    const key = JSON.stringify([id(el.parentNode), role, name, el.getAttribute('value'), el.getAttribute('href')]);
    const flags = [el.matches('a[download]') && 'download', (el.checked || el.ariaChecked === 'true') && 'checked', el.matches(':disabled,[aria-disabled=true]') && 'disabled',
      el.ariaExpanded === 'true' && 'expanded', el.value && !['checkbox', 'radio', 'file'].includes(el.type) && 'value=' + JSON.stringify(String(el.value).slice(0, 100))];
    const line = [role.slice(0, 50), JSON.stringify(name.slice(0, 150)), '[ref_' + number + ']', ...flags].filter(Boolean).join(' ');
    return { number, key: textWork < 0 || name.length > 1024 ? null : key, line };
  }
  const scope = JSON.stringify([ref || 0, all, p.depth]);
  const page = p.cursor ? state.cursor : { iterator: walk(target || document.body || document.documentElement), lines: [], method };
  if (!page || page.method !== method || (p.cursor && p.cursor !== page.token)) return error('document_changed', 'Cursor expired.');
  const previous = !p.cursor && state.previous?.scope === scope ? state.previous : null;
  const delta = previous && !p.full;
  const hints = [];
  if (!page.lines.length && !page.done) {
    const items = new Map(), keys = new Map(), matches = [];
    const tokens = p.query?.toLowerCase().split(/\s+/).slice(0, 16);
    for (let i = 0; i < 1800; i++) {
      const step = page.iterator.next();
      if (step.done) { page.done = true; break; }
      const [el] = step.value;
      if (!el.isConnected) continue;
      if (plain) {
        if (el.nodeType === 3 && el.parentElement && el.data.trim() && visible(el.parentElement) && !protectedField(el.parentElement)) {
          page.lines.push(el.data.trim().replaceAll('<</page-content>>', '&lt;&lt;/page-content>>'));
        }
        continue;
      }
      if (el.nodeType === 3 && !tokens && !all && el.data.trim() && el.parentElement?.matches('main,article,section,body') &&
          visible(el.parentElement) && !protectedField(el.parentElement)) {
        const number = id(el), line = 'text ' + JSON.stringify(el.data.trim().slice(0, 300));
        items.set(number, { number, line, key: null });
        if (!delta || previous.items.get(number)?.line !== line) page.lines.push((delta ? '~ ' : '') + line);
        continue;
      }
      if (el.nodeType !== 1 || !el.matches(interactive + (all ? ',p,li,td,th,article,section,div,span' : '')) ||
          sensitive(el) || el.matches('input[type=file]') || !visible(el)) continue;
      const item = describe(el);
      if (tokens) {
        const haystack = (item.line + ' ' + safeText(el)).toLowerCase();
        const score = tokens.filter(token => haystack.includes(token)).length;
        if (score) matches.push({ ...item, score });
        continue;
      }
      items.set(item.number, item);
      keys.set(item.key, keys.has(item.key) ? null : item.number);
      const old = previous?.items.get(item.number);
      if (!delta) page.lines.push(item.line);
      else if (old?.line !== item.line) page.lines.push((old ? '~ ' : '+ ') + item.line);
    }
    if (tokens) {
      page.lines = matches.sort((a, b) => b.score - a.score).slice(0, 20).map(m => m.line);
    } else if (!plain && !p.cursor) {
      if (previous) for (const [number, item] of previous.items) {
        if (items.has(number)) continue;
        if (delta) page.lines.push('- ' + item.line);
        const candidate = keys.get(item.key);
        if (item.key && page.done && previous.done && candidate && !previous.items.has(candidate) && previous.keys.get(item.key) === number && hints.length < 8)
          hints.push(['ref_' + number, 'ref_' + candidate]);
      }
      state.previous = { scope, items, keys, done: page.done };
    }
  }
  let text = '';
  while (page.lines.length) {
    const line = page.lines[0];
    if (text.length + line.length > 7890) {
      if (!text) { text = line.slice(0, 7890); page.lines[0] = line.slice(7890); }
      break;
    }
    text += (text ? '\n' : '') + page.lines.shift();
  }
  const omitted = page.lines.length + (page.done ? 0 : 1);
  page.token = nonce();
  state.cursor = omitted ? page : null;
  if (plain) text = '<<page-content nonce=' + nonce() + '>>\n' + text + '\n<</page-content>>';
  else if (!text && delta) text = 'no change';
  return result({ text, omitted, ...(omitted ? { next_cursor: page.token } : {}), ...(hints.length ? { data: { hints } } : {}) });
}
