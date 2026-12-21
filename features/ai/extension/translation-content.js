// Injected on an explicit activeTab grant, in the extension's isolated world.
(() => {
  if (globalThis.__breezerTranslation) return;
  globalThis.__breezerTranslation = true;
  let originals = new WeakMap();
  const translatedNodes = new Set();
  const excluded = 'script,style,noscript,template,pre,code,kbd,samp,input,textarea,select,button,svg,math,canvas,video,audio,[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,[hidden],[aria-hidden="true"]';
  let port, observer, timer, navigationTimer, cancelWait, walker;
  let active = false, busy = false, epoch = 0, url = location.href, total = 0, skipped = 0, characters = 0, outputCharacters = 0;
  let dynamic = false, batchId = 0, skippedNodes = new WeakSet();
  let localToken, localRun, viewportTimer, priority = [];
  const post = message => { try { port?.postMessage(message); } catch { stop(); } };
  // Closed <details>, opacity:0 and content-visibility:hidden text is not visible.
  // A display:contents parent has no box, so its text is measured directly.
  // Text placed directly in a closed <details> keeps a visible parent, so only
  // text inside its own <summary> counts as shown.
  const inClosedDetails = node => {
    for (let details = node.parentElement?.closest('details:not([open])'); details; details = details.parentElement?.closest('details:not([open])')) {
      if (!details.querySelector(':scope > summary')?.contains(node)) return true;
    }
    return false;
  };
  const visible = node => {
    if (inClosedDetails(node)) return false;
    let box = node.parentElement;
    while (box && getComputedStyle(box).display === 'contents') box = box.parentElement;
    if (!box?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || getComputedStyle(node.parentElement).visibility !== 'visible') return false;
    if (box === node.parentElement) return true;
    const range = document.createRange(); range.selectNodeContents(node);
    return range.getClientRects().length > 0;
  };
  const allowed = node => {
    const parent = node.parentElement;
    return node.isConnected && parent && !parent.closest(excluded) && /\p{L}/u.test(node.data) && visible(node);
  };
  function stop() {
    active = false; busy = false; epoch++;
    localRun?.controller.abort();
    localRun?.translator?.destroy();
    localRun = null; priority = [];
    clearTimeout(viewportTimer); viewportTimer = null;
    cancelWait?.(); cancelWait = null; walker = null;
    observer?.disconnect(); clearTimeout(timer); timer = null;
  }
  function restore() {
    stop();
    // Detached nodes are restored too; a page may reattach them later.
    for (const reference of translatedNodes) {
      const node = reference.deref(), record = node && originals.get(node);
      if (record && node.data === record.translated) node.data = record.original;
    }
    originals = new WeakMap(); translatedNodes.clear(); skippedNodes = new WeakSet(); total = 0; skipped = 0; characters = 0; outputCharacters = 0;
  }
  function checkNavigation() {
    if (location.href === url) return false;
    restore(); url = location.href; localToken = null;
    post({ type: 'status', state: 'navigation', total: 0, message: 'Page changed. Open Translate page again to translate this page.' });
    return true;
  }
  // Look ahead once before normal document traversal. Yield between slices
  // and cap retained nodes even on pages with many overlapping elements.
  function prioritizeViewport() {
    let cursor;
    const visibleNodes = new Set();
    const range = document.createRange();
    let visited = 0;
    function collect() {
      viewportTimer = null;
      if (!active || checkNavigation()) return;
      const root = document.body || document.documentElement;
      if (!cursor || cursor.root !== root || !root.contains(cursor.currentNode)) {
        // Keep visible nodes across restarts without counting a node twice.
        // The visit limit still applies on pages that replace content in a loop.
        for (const node of visibleNodes) if (!root.contains(node)) visibleNodes.delete(node);
        cursor = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      }
      const deadline = performance.now() + 8;
      let node;
      while (visited < 50000 && visibleNodes.size < 256 && (node = cursor.nextNode())) {
        visited++;
        if (allowed(node)) {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth) visibleNodes.add(node);
        }
        if (performance.now() >= deadline) {
          viewportTimer = setTimeout(collect, 0);
          return;
        }
      }
      priority = [...visibleNodes];
      scan();
    }
    collect();
  }

  async function translateLocally(batch, session) {
    const { signal } = session.controller;
    if (!session.translator) {
      let sourceLanguage = session.source;
      if (sourceLanguage === 'auto') {
        if (await globalThis.LanguageDetector?.availability() !== 'available')
          throw new Error('On-device detection unavailable. Choose a source language.');
        signal.throwIfAborted();
        const detector = await LanguageDetector.create({ signal });
        try {
          signal.throwIfAborted();
          const [best] = await detector.detect(batch.map(part => part.text).join(' '), { signal });
          if (!best?.detectedLanguage || !(best.confidence >= 0.6))
            throw new Error('Language uncertain. Choose a source language.');
          sourceLanguage = best.detectedLanguage;
        } finally { detector.destroy(); }
      }
      signal.throwIfAborted();
      if (sourceLanguage === session.target) throw new Error('The detected language matches the target.');
      const pair = { sourceLanguage, targetLanguage: session.target };
      if (await Translator.availability(pair) !== 'available')
        throw new Error('This language pair is unavailable on this device. Choose another pair.');
      signal.throwIfAborted();
      const translator = await Translator.create({ ...pair, signal });
      if (signal.aborted) { translator.destroy(); signal.throwIfAborted(); }
      session.translator = translator;
    }
    const values = [];
    for (const { item, text } of batch) {
      signal.throwIfAborted();
      if (checkNavigation() || !allowed(item.node) || item.node.data !== item.original) {
        item.dropped = true; values.push(''); continue;
      }
      const value = await session.translator.translate(text, { signal });
      if (typeof value !== 'string' || !value.trim()) throw new Error('On-device translation returned no text.');
      values.push(value);
    }
    return values;
  }

  // A pending scan is kept, so continuous page mutations cannot starve translation.
  const mutationDelay = 200;
  let scheduledDelay;
  function schedule(delay) {
    if (!active || busy || timer) return;
    scheduledDelay = delay;
    timer = setTimeout(() => { timer = null; scan(); }, delay);
  }
  function scan() {
    if (!active || busy || checkNavigation()) return;
    // A cursor removed by the page cannot continue the traversal; restart and
    // skip text that is already translated.
    const root = document.body || document.documentElement;
    if (!walker || walker.root !== root || !root.contains(walker.currentNode)) walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = []; let size = 0, node;
    const viewport = priority.length > 0;
    while ((node = viewport ? priority.shift() : walker.nextNode())) {
      const record = originals.get(node);
      if ((record && node.data === record.translated) || skippedNodes.has(node) || !allowed(node)) continue;
      // Oversized nodes are split by code point into bounded batches below.
      if (total + nodes.length >= 50000 || node.data.length > 100000 || characters + size + node.data.length > 1000000) { skipped++; skippedNodes.add(node); continue; }
      if (nodes.length === 32 || (nodes.length && size + Math.min(node.data.length, 3500) > 4000)) {
        if (viewport) priority.unshift(node);
        else walker.currentNode = node.previousSibling || node.parentNode;
        break;
      }
      nodes.push(node); size += node.data.length;
    }
    // Keep detached nodes' originals so Restore still works if they return.
    for (const reference of translatedNodes) if (!reference.deref()) translatedNodes.delete(reference);
    if (!nodes.length && viewport) { scan(); return; }
    if (!nodes.length) {
      post({ type: 'status', state: 'done', total, skipped, message: total ? (dynamic ? 'Translated. Watching for new text on this page.' : 'Page translated.') : 'No supported text found. PDFs, frames, editors, hidden text and code are excluded.' });
      if (!dynamic) stop();
      return;
    }
    busy = true;
    // Count attempted input even if a page edits nodes before responses arrive.
    characters += nodes.reduce((count, node) => count + node.data.length, 0);
    const run = epoch;
    const pending = nodes.map(node => ({ node, original: node.data, parts: [] }));
    // One batch is in flight at a time. Long text nodes retain their identity.
    const translate = async () => {
      for (const item of pending) {
        item.chunks = [];
        let remaining = item.original;
        while (remaining.length > 3500) {
          let boundary = Math.max(remaining.lastIndexOf('\n', 3499), remaining.lastIndexOf(' ', 3499));
          boundary = boundary >= 1750 ? boundary + 1 : 3500;
          if (/[\uD800-\uDBFF]/u.test(remaining[boundary - 1])) boundary--;
          item.chunks.push(remaining.slice(0, boundary)); remaining = remaining.slice(boundary);
        }
        if (remaining) item.chunks.push(remaining);
      }
      let queue = [];
      for (const item of pending) {
        for (const chunk of item.chunks) {
          const text = chunk.trim();
          const prefix = chunk.match(/^\s*/u)[0], suffix = text ? chunk.match(/\s*$/u)[0] : '';
          const index = item.parts.length; item.parts.push(text ? null : chunk);
          if (text) queue.push({ item, index, text, prefix, suffix });
        }
      }
      while (queue.length && active && run === epoch) {
        // Never send text whose node changed or became ineligible after collection.
        for (const item of pending) if (!item.dropped && (!allowed(item.node) || item.node.data !== item.original)) item.dropped = true;
        queue = queue.filter(part => !part.item.dropped);
        if (!queue.length) break;
        const batch = []; let length = 0;
        while (queue.length && batch.length < 32 && length + queue[0].text.length <= 4000) { const part = queue.shift(); batch.push(part); length += part.text.length; }
        const values = localRun ? await translateLocally(batch, localRun) : await new Promise((resolve, reject) => {
          // crypto.randomUUID is unavailable on non-secure (http) pages.
          const id = ++batchId;
          const listener = message => {
            if (message.id !== id) return;
            port.onMessage.removeListener(listener); cancelWait = null;
            message.error ? reject(new Error(message.error)) : resolve(message.texts);
          };
          port.onMessage.addListener(listener);
          cancelWait = () => { port?.onMessage.removeListener(listener); reject(new Error('Translation cancelled.')); };
          post({ type: 'batch', id, texts: batch.map(part => part.text) });
        });
        if (!active || run !== epoch || checkNavigation()) return;
        if (!Array.isArray(values) || values.length !== batch.length || values.some(t => typeof t !== 'string')) throw new Error('Invalid translation batch.');
        batch.forEach((part, i) => { part.item.parts[part.index] = part.prefix + values[i] + part.suffix; });
      }
      if (!active || run !== epoch) return;
      observer?.disconnect();
      for (const { node, original, parts, dropped } of pending) {
        if (dropped || !allowed(node) || node.data !== original) continue;
        const translated = parts.join('');
        if (outputCharacters + translated.length > 4000000) throw new Error('Translation text limit reached. Restore the original or translate a shorter page.');
        outputCharacters += translated.length;
        if (!originals.has(node)) translatedNodes.add(new WeakRef(node));
        originals.set(node, { original, translated }); node.data = translated; total++;
      }
      observe(); busy = false;
      post({ type: 'status', state: 'loading', total, message: `Translated ${total} text sections…` });
      // Yield between batches. Only a page mutation invalidates the cursor
      // during a request and calls for a debounced rescan.
      schedule(walker ? 0 : mutationDelay);
    };
    void translate().catch(error => {
      if (run !== epoch) return;
      stop(); post({ type: 'status', state: 'error', total, message: error.message });
    });
  }
  function observe() {
    if (!dynamic || !active) return;
    observer ||= new MutationObserver(() => {
      // Viewport collection already leads into a fresh full-document scan.
      if (viewportTimer) return;
      // Replace an immediate first scan or continuation once. Further
      // mutations keep the same deadline even on a continuously changing page.
      if (timer && scheduledDelay === 0) { clearTimeout(timer); timer = null; }
      walker = null;
      schedule(mutationDelay);
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'class', 'style', 'translate', 'contenteditable', 'aria-hidden'] });
  }
  // A separate, token-bound command keeps local text out of the provider
  // protocol. Stop, restore and disconnect still use the original page port.
  chrome.runtime.onMessage?.addListener((message, sender, reply) => {
    if (message?.type !== 'translate-installed' || !port || !localToken || message.token !== localToken ||
        sender.id !== chrome.runtime.id || sender.url?.split('?')[0] !== chrome.runtime.getURL('translation.html')) return;
    if (active || checkNavigation() || message.consent !== true ||
        !['text/html', 'application/xhtml+xml'].includes(document.contentType)) { reply(false); return; }
    restore();
    active = true; dynamic = message.dynamic === true;
    localRun = { source: message.source, target: message.target, controller: new AbortController() };
    reply(true);
    post({ type: 'status', state: 'loading', total: 0, message: 'Translating on this device…' });
    prioritizeViewport();
    observe();
  });
  chrome.runtime.onConnect.addListener(connection => {
    if (connection.name !== 'breezer-translation-page') return;
    stop(); port?.disconnect(); port = connection;
    if (location.href !== url) { restore(); url = location.href; }
    clearInterval(navigationTimer); navigationTimer = setInterval(checkNavigation, 250);
    localToken = globalThis.Translator?.availability && globalThis.Translator?.create && globalThis.crypto?.randomUUID?.();
    post({ type: 'status', localToken, state: translatedNodes.size ? 'paused' : 'ready', total, message: translatedNodes.size ? 'Translated text remains on this page. Restore original or translate again.' : 'Ready to translate.' });
    port.onMessage.addListener(message => {
      if (message.type === 'exclude') { localToken = null; restore(); return; }
      if (message.type === 'restore') { restore(); post({ type: 'status', state: 'ready', total, message: 'Original text restored.' }); }
      if (message.type === 'cancel') { stop(); post({ type: 'status', state: 'cancelled', total, message: 'Stopped. Translated text remains until you restore the original.' }); }
      if (message.type === 'start') {
        if (!['text/html', 'application/xhtml+xml'].includes(document.contentType)) { post({ type: 'status', state: 'error', message: 'Only HTML pages are supported. PDFs and other documents cannot be translated.' }); return; }
        restore(); url = location.href; active = true; dynamic = message.dynamic === true;
        observe();
        if (globalThis.scrollY || globalThis.scrollX) prioritizeViewport();
        else schedule(0);
      }
    });
    port.onDisconnect.addListener(() => { if (port === connection) { stop(); clearInterval(navigationTimer); port = null; } });
  });
  addEventListener('pagehide', () => { restore(); clearInterval(navigationTimer); });
  addEventListener('popstate', checkNavigation);
  addEventListener('hashchange', checkNavigation);
})();
