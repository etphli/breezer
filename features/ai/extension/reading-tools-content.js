(() => {
  if (globalThis.breezerReadingLoaded || chrome.extension.inIncognitoContext || window !== top || !/^https?:$/.test(location.protocol)) return;
  globalThis.breezerReadingLoaded = true;
  const site = location.hostname;
  const hidden = 'breezer-reading-hidden:' + location.protocol + '//' + site;
  const access = readingAccess => chrome.runtime.sendMessage({ readingAccess }).catch(() => null);
  const dark = 'breezer-reading-dark';
  const except = 'breezer-reading-except:' + site;
  const type = 'breezer-reading-type';
  const automaticDark = 'breezer-reading-automatic-dark';
  const allowed = 'breezer-reading-allowed:' + location.protocol + '//' + site;
  const keys = [allowed, hidden, dark, automaticDark, except, type];
  let manualDark = false;
  let manualHiding = false;
  let refreshAccess;
  const store = chrome.storage.local;
  const prefs = {};
  const hiding = new CSSStyleSheet();
  const night = new CSSStyleSheet();
  const sheet = (style, active) => {
    if (document.adoptedStyleSheets.includes(style) === active) return;
    if (active) document.adoptedStyleSheets.push(style);
    else document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== style);
  };

  // Inspect only the page canvas. A class or inline theme change can switch
  // the site's own palette after first paint.
  const system = matchMedia('(prefers-color-scheme: dark)');
  const observer = new MutationObserver(adapt);
  function adapt() {
    observer.disconnect();
    system.removeEventListener('change', adapt);
    if (!prefs[dark] || (!manualDark && !prefs[automaticDark]) || prefs[except] || !document.body) {
      sheet(night, false);
      return;
    }
    system.addEventListener('change', adapt);
    sheet(night, false);
    const schemes = getComputedStyle(document.documentElement).colorScheme.split(' ');
    let light = !schemes.includes('dark') || (schemes.includes('light') && !system.matches);
    for (const node of [document.documentElement, document.body]) {
      observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
      const color = getComputedStyle(node).backgroundColor;
      const rgb = color.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      if (rgb) {
        if (Number(rgb[4] ?? 1) > 0.5) light = rgb[1] * .213 + rgb[2] * .715 + rgb[3] * .072 > 115;
      } else {
        // Chromium preserves modern color spaces such as OKLCH in computed
        // styles. Convert the CSS color alone, without sampling page pixels.
        const context = new OffscreenCanvas(1, 1).getContext('2d');
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
        if (alpha > 127) light = r * .213 + g * .715 + b * .072 > 115;
      }
    }
    sheet(night, light);
  }
  night.replaceSync(`
    html { filter: invert(1) hue-rotate(180deg) !important; }
    :where(html) { background-color: white; }
    img, video, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }
  `);
  function apply() {
    hiding.replaceSync('');
    for (const selector of (manualHiding || prefs[allowed] ? prefs[hidden] || [] : [])) {
      try { hiding.insertRule(selector + ' { display: none !important }'); } catch { /* stale rule */ }
    }
    sheet(hiding, hiding.cssRules.length > 0);
    adapt();
  }
  const ready = store.get(keys).then(values => { Object.assign(prefs, values); apply(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const changed = keys.filter(key => Object.hasOwn(changes, key));
    for (const key of changed) prefs[key] = changes[key].newValue;
    // Revocation must also stop a rule in documents where tools were
    // previously invoked. A later manual action can opt back in for this page.
    if (changes[automaticDark]?.oldValue && !prefs[automaticDark]) manualDark = false;
    if (changes[allowed]?.oldValue && !prefs[allowed]) manualHiding = false;
    if (changed.some(key => key !== type)) apply();
    if (changes[automaticDark] || changes[allowed]) void refreshAccess?.();
  });

  function node(tag, text, parent) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    parent.append(element);
    return element;
  }
  function button(parent, text, action) {
    const control = node('button', text, parent);
    control.onclick = event => { if (event.isTrusted) action(); };
    return control;
  }
  function choice(parent, label, options, index, change) {
    const select = node('select', '', parent);
    select.setAttribute('aria-label', label);
    for (const text of options) node('option', text, select);
    select.selectedIndex = index;
    select.onchange = () => change(select.selectedIndex);
    return select;
  }

  const blocks = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote', 'pre', 'ol', 'ul', 'li']);
  const inline = new Set(['em', 'strong', 'b', 'i', 'code', 'br']);
  const excluded = 'nav,aside,footer,form,dialog,[contenteditable],[aria-hidden="true" i],[hidden],' +
    'script,style,noscript,template,iframe,object,embed,canvas,audio,video,picture,img,input,textarea,select,button';

  function readable(element) {
    if (!(element instanceof HTMLElement) || element.matches(excluded)) return false;
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
      getComputedStyle(element).display === 'contents';
  }

  // Bound both source discovery and extraction, even on deeply nested pages
  // or pages with millions of siblings. Never materialize a page-wide NodeList.
  function readingSource() {
    let main;
    let remaining = 20000;
    function findArticle(parent, depth) {
      if (depth >= 64) return;
      for (let child = parent.firstChild; child && remaining > 0; child = child.nextSibling) {
        remaining--;
        if (!readable(child)) continue;
        if (child.localName === 'article') return child;
        if (!main && child.matches('main,[role="main"]')) main = child;
        const article = findArticle(child, depth + 1);
        if (article) return article;
      }
    }
    return findArticle(document.body, 0) || main || document.body;
  }

  function readingContent(source) {
    const fragment = document.createDocumentFragment();
    const base = document.baseURI;
    // A semantic article or main may contain its prose directly. Keep the
    // document-body fallback selective to avoid collecting page controls.
    const semantic = source !== document.body;
    let nodes = 20000;
    let characters = 200000;
    let linkCharacters = 100000;
    function webLink(element) {
      const raw = element.getAttribute('href');
      if (!raw || raw.length > 4096 || base.length > 8192 || !raw.trim()) return;
      let url;
      try { url = new URL(raw, base); } catch { return; }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.href.length > linkCharacters) return;
      linkCharacters -= url.href.length;
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_self';
      link.rel = 'noopener noreferrer';
      return link;
    }
    // Construct fresh nodes only. Flatten unknown wrappers and rejected links
    // so their visible text survives without page attributes or listeners.
    function copy(parent, output, depth) {
      if (depth >= 64) return;
      const allowInline = semantic || output !== fragment;
      for (let child = parent.firstChild; child && nodes > 0 && characters > 0; child = child.nextSibling) {
        nodes--;
        if (child.nodeType === Node.TEXT_NODE && allowInline) {
          const text = child.substringData(0, characters);
          characters -= text.length;
          output.append(text);
          continue;
        }
        if (!readable(child)) continue;
        const tag = child.localName;
        let target;
        if (blocks.has(tag) || (semantic && tag === 'div') || (allowInline && inline.has(tag))) target = document.createElement(tag);
        else if (allowInline && tag === 'a') target = webLink(child);
        copy(child, target || output, depth + 1);
        if (target && (tag === 'br' || target.hasChildNodes())) output.append(target);
      }
    }
    copy(source, fragment, 0);
    return fragment;
  }

  function reader(dialog, close) {
    dialog.className = 'reader';
    const header = node('header', '', dialog);
    const article = node('article', '', dialog);
    const sizes = [16, 18, 21, 24, 28];
    const fonts = ['Georgia, serif', 'system-ui, sans-serif', 'ui-monospace, monospace'];
    let { size = 2, font = 0 } = prefs[type] || {};
    const render = () => {
      article.style.fontSize = sizes[size] + 'px';
      article.style.fontFamily = fonts[font];
    };
    const save = () => { render(); void store.set({ [type]: { font, size } }); };
    choice(header, 'Typeface', ['Serif', 'Sans serif', 'Monospace'], font, i => { font = i; save(); });
    choice(header, 'Text size', sizes.map(n => n + ' px'), size, i => { size = i; save(); });
    button(header, 'Exit reader', close);
    render();

    const content = document.body && readable(document.body) && readingContent(readingSource());
    if (!content || !content.textContent.trim()) {
      node('p', 'No readable article found on this page.', article);
      return;
    }
    node('small', site, article);
    if (content.firstElementChild?.localName !== 'h1') node('h1', document.title.slice(0, 512), article);
    article.append(content);
  }

  function settings(dialog, close) {
    const header = node('header', '', dialog);
    node('strong', 'Reading tools', header);
    button(header, 'Done', close);
    const panel = node('section', '', dialog);
    const status = node('p', '', panel);
    status.setAttribute('role', 'status');
    const retryDark = button(panel, 'Allow automatic darkening', () => access('dark'));
    const retrySite = button(panel, 'Allow hiding on this site', () => access('site'));
    retryDark.hidden = retrySite.hidden = true;
    async function updateAccess() {
      const grants = await access('status');
      retryDark.hidden = !prefs[dark] || grants?.all;
      retrySite.hidden = !prefs[hidden]?.length || grants?.here;
      status.textContent = '';
      if (!retryDark.hidden || !retrySite.hidden) {
        status.textContent = 'Some settings apply only when you open reading tools. Allow access to apply them on future visits.';
      } else if (grants?.all && !prefs[dark]) {
        status.textContent = 'Automatic darkening is off. To revoke access to all sites, change site access in extension settings.';
      }
    }
    refreshAccess = updateAccess;
    window.addEventListener('focus', updateAccess);
    dialog.addEventListener('close', () => {
      window.removeEventListener('focus', updateAccess);
      if (refreshAccess === updateAccess) refreshAccess = null;
    }, { once: true });
    void updateAccess();
    function toggle(label, key) {
      const row = node('label', '', panel);
      const input = node('input', '', row);
      input.type = 'checkbox';
      input.checked = !!prefs[key];
      row.append(label);
      input.onchange = async () => {
        try {
          if (key === dark && input.checked) manualDark = true;
          if (input.checked) await store.set({ [key]: true });
          else await store.remove(key);
          if (key === dark && input.checked) await access('dark');
          await updateAccess();
        } catch {
          input.checked = !input.checked;
          status.textContent = 'Could not save this setting.';
        }
      };
    }
    toggle('Darken light pages automatically', dark);
    toggle('Never darken ' + site, except);
    node('h2', 'Hidden on ' + site, panel);
    const list = node('div', '', panel);
    function draw(rules) {
      list.replaceChildren();
      if (!rules.length) node('p', 'No hidden elements.', list);
      for (const rule of rules) {
        const row = node('div', '', list);
        node('code', rule, row);
        button(row, 'Restore', async () => {
          const remaining = ((await store.get(hidden))[hidden] || []).filter(s => s !== rule);
          if (remaining.length) await store.set({ [hidden]: remaining });
          else await store.remove(hidden);
          draw(remaining);
          await updateAccess();
        });
      }
    }
    draw(prefs[hidden] || []);
  }

  function selectorFor(element) {
    const path = [];
    while (element && element !== document.body && element !== document.documentElement) {
      if (element.id && document.querySelectorAll('#' + CSS.escape(element.id)).length === 1) {
        path.unshift('#' + CSS.escape(element.id));
        return path.join(' > ');
      }
      const tag = CSS.escape(element.localName);
      const siblings = Array.from(element.parentElement.children).filter(s => s.localName === element.localName);
      path.unshift(tag + ':nth-of-type(' + (siblings.indexOf(element) + 1) + ')');
      element = element.parentElement;
    }
    return path.length ? 'body > ' + path.join(' > ') : '';
  }

  function picker(host, root, close) {
    host.popover = 'manual';
    const hint = node('aside', 'Click to hide on ' + site + ' · Esc to cancel', root);
    const outline = node('div', '', root);
    outline.className = 'outline';
    host.showPopover();
    const target = event => {
      host.style.setProperty('pointer-events', 'none', 'important');
      const element = document.elementFromPoint(event.clientX, event.clientY);
      host.style.setProperty('pointer-events', 'auto', 'important');
      return element && document.body.contains(element) && element !== document.body ? element : null;
    };
    host.onpointermove = event => {
      const element = target(event);
      outline.hidden = !element;
      if (!element) return;
      const { x, y, width, height } = element.getBoundingClientRect();
      Object.assign(outline.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
    };
    host.onclick = async event => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      const element = target(event);
      if (!element) return;
      const selector = selectorFor(element);
      if (!selector || document.querySelector(selector) !== element) return;
      try {
        const rules = (await store.get(hidden))[hidden] || [];
        await store.set({ [hidden]: [...new Set([...rules, selector])] });
        close();
        await access('site');
      } catch { hint.textContent = 'Could not save this element. Esc to cancel.'; }
    };
  }

  let dismiss;
  chrome.runtime.onMessage.addListener(message => {
    if (message?.pageUrl !== location.href) return;
    const action = message?.breezerReading;
    if (!['breezer-reading-reader', 'breezer-reading-hide', 'breezer-reading-settings'].includes(action)) return;
    dismiss?.();
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important';
    const root = host.attachShadow({ mode: 'closed' });
    const cancel = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
    };
    const position = action === 'breezer-reading-reader'
      ? { left: scrollX, top: scrollY, behavior: 'instant' } : null;
    const close = () => {
      window.removeEventListener('keydown', cancel, true);
      root.querySelector('dialog')?.close();
      host.remove();
      if (position && location.href === message.pageUrl) window.scrollTo(position);
      if (dismiss === close) dismiss = null;
    };
    dismiss = close;
    void ready.then(() => {
      if (dismiss !== close) return;
      manualDark = manualHiding = true;
      apply();
      node('style', `
        :host { color-scheme: light dark; }
        * { box-sizing: border-box; }
        dialog, aside {
          color-scheme: light dark;
          --ink: light-dark(#19353d, #e3efed);
          --paper: light-dark(#fafdfc, #14252b);
          --sea: light-dark(#05685f, #82dfce);
          --wash: light-dark(#e5f2ef, #284147);
          background: var(--paper); color: var(--ink); font: 15px/1.5 system-ui, sans-serif;
          padding: 0; border: 0; border-radius: 14px; width: min(440px, 94vw);
          overflow-wrap: anywhere; overscroll-behavior: contain;
        }
        dialog::backdrop { background: #112c367a; }
        .reader { width: 100vw; height: 100dvh; max-width: none; max-height: none; border-radius: 0; }
        header, section div div, label { display: flex; align-items: center; gap: 8px; }
        header { position: sticky; top: 0; background: var(--paper); padding: 12px 16px; border-bottom: 1px solid var(--wash); flex-wrap: wrap; }
        .reader header { justify-content: center; }
        button, select { font: 550 14px system-ui; padding: 8px 10px; border-radius: 7px; border: none; background: var(--wash); color: var(--sea); cursor: pointer; }
        button:hover, select:hover { text-decoration: underline; }
        :focus-visible { outline: 2px solid var(--sea); outline-offset: 2px; }
        section { padding: 0 18px 18px; }
        section div div, label { padding: 8px 0; }
        section h2 { font-size: 16px; margin: 20px 0 4px; }
        section p, small { color: var(--sea); }
        input { accent-color: var(--sea); width: 18px; height: 18px; flex: none; }
        dialog:not(.reader) button { margin-left: auto; }
        article { max-width: min(64ch, 90vw); margin: 6vh auto 20vh; line-height: 1.7; }
        small { font: 550 15px system-ui; }
        h1 { font-size: 2em; line-height: 1.12; margin: .4em 0 .85em; text-wrap: balance; }
        blockquote { margin-inline: 0; border-left: 3px solid var(--sea); padding-inline-start: 1em; }
        article a { color: var(--sea); text-underline-offset: .15em; }
        pre { white-space: pre-wrap; }
        aside, .outline { position: fixed; pointer-events: none; }
        aside { top: 12px; left: 50%; transform: translateX(-50%); padding: 10px 16px; width: max-content; max-width: 90vw; z-index: 1; box-shadow: 0 2px 20px #122f3630; }
        .outline { outline: 3px solid #008978; background: #25d2b633; }
      `, root);
      document.documentElement.append(host);
      window.addEventListener('keydown', cancel, true);
      if (action === 'breezer-reading-hide') return picker(host, root, close);
      const dialog = node('dialog', '', root);
      dialog.setAttribute('aria-label', action === 'breezer-reading-reader' ? 'Reader' : 'Reading tools');
      dialog.oncancel = close;
      if (action === 'breezer-reading-reader') reader(dialog, close);
      else settings(dialog, close);
      dialog.showModal();
    });
  });
})();
