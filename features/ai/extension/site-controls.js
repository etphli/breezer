import { cleanLink } from './link-actions.js';

const id = 'breezer-site-controls';

export function registerSiteControls(api) {
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.remove(id, () => {
      void api.runtime.lastError;
      api.contextMenus.create({
        id, title: 'Site controls…', contexts: ['page', 'selection'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
    });
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== id || !tab?.active || tab.incognito || !Number.isInteger(tab.id) ||
        info.pageUrl !== tab.url || !/^https?:\/\//.test(tab.url)) return;
    void api.scripting.executeScript({
      target: { tabId: tab.id }, func: showSiteControls, args: [tab.url, cleanLink(tab.url)],
    }).catch(() => {}); // Protected pages and lost activeTab grants.
  });

  api.runtime.onMessage.addListener((message, sender, reply) => {
    const action = message?.siteControls;
    const tab = sender.tab;
    if (!['permissions', 'extensions'].includes(action) || sender.frameId !== 0 ||
        !tab?.active || tab.incognito || !/^https?:\/\//.test(sender.url)) return;
    const url = action === 'extensions' ? 'chrome://extensions/' :
      'chrome://settings/content/siteDetails?site=' + encodeURIComponent(new URL(sender.url).origin);
    void api.tabs.create({ url, windowId: tab.windowId, openerTabId: tab.id })
      .then(() => reply(true), () => reply(false));
    return true;
  });
}

// Serialized into the extension's isolated world for this document only.
function showSiteControls(expected, link) {
  if (location.href !== expected || document.hidden || window !== top) return;
  globalThis.breezerCloseSiteControls?.();
  const previous = document.activeElement;
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important';
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    section {
      color-scheme: light dark;
      --ink: light-dark(#17302c,#edf9f5);
      --wash: light-dark(#eef9f5,#233e37);
      --line: light-dark(#d4e1dd,#426057);
      --accent: light-dark(#1d705b,#86e1c3);
      position: fixed; inset: 12px 12px auto auto; margin: 0;
      box-sizing: border-box; width: min(310px,100vw - 24px); max-height: calc(100vh - 24px);
      overflow: auto; background: light-dark(white,#172a25); color: var(--ink);
      border: 1px solid var(--line); border-radius: 16px; padding: 10px;
      box-shadow: 0 6px 32px #001d1833; font: 13px/1.4 -apple-system,system-ui,sans-serif;
      direction: ltr; text-align: left;
    }
    header, div { display: flex; align-items: center; gap: 4px }
    strong { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding-left: 9px }
    button { font: inherit; color: inherit; border: none; border-radius: 8px; background: transparent;
      padding: 8px; min-width: 32px }
    button:enabled { cursor: pointer }
    button:disabled { opacity: .45 }
    button:enabled:hover { background: var(--wash) }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px }
    div { margin: 6px 0 }
    div.find button:first-child { flex: 1; text-align: left; border: 1px solid var(--line) }
    div.links button { flex: auto; background: var(--wash); color: var(--accent); font-weight: 600 }
    div.links button:hover { box-shadow: inset 0 0 0 1px var(--accent) }
    section > button { width: 100%; text-align: left }
    section > button::after { content: '↗'; float: right; color: var(--accent) }
    output:not(:empty) { display: block; padding: 6px 8px; color: var(--accent) }
  `);
  root.adoptedStyleSheets = [sheet];
  function add(parent, tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  const panel = add(root, 'section');
  panel.popover = 'manual';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Site controls');
  function close() {
    const restore = document.activeElement === host;
    host.remove();
    delete globalThis.breezerCloseSiteControls;
    if (restore && previous?.isConnected) previous.focus({ preventScroll: true });
  }
  globalThis.breezerCloseSiteControls = close;
  function button(parent, text, action, label = text) {
    const node = add(parent, 'button', text);
    node.setAttribute('aria-label', label);
    node.title = label;
    node.onclick = async event => {
      if (!event.isTrusted || document.hidden) return;
      if (location.href !== expected) return close();
      status.textContent = '';
      await action();
    };
    return node;
  }
  const header = add(panel, 'header');
  add(header, 'strong', location.host).title = location.origin;
  button(header, '×', close, 'Close');
  const links = add(panel, 'div');
  links.className = 'links';
  button(links, 'Copy clean link', async () => {
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = 'Link copied';
    } catch { status.textContent = 'Clipboard unavailable. Check site permissions.'; }
  });
  if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url: link }))) {
    button(links, 'Share…', async () => {
      try { await navigator.share({ url: link }); }
      catch (error) {
        if (error.name !== 'AbortError') status.textContent = 'Sharing unavailable. Try copying the link.';
      }
    });
  }
  const row = add(panel, 'div');
  row.className = 'find';
  let query = '';
  const start = button(row, 'Find on page…', () => {
    // Page capture listeners can observe even closed shadow DOM input events.
    const value = window.prompt('Find on page', query);
    if (value === null) return;
    query = value;
    if (query) find(false, next);
    else prev.disabled = next.disabled = true;
  });
  const prev = button(row, '↑', () => find(true, prev), 'Previous match');
  const next = button(row, '↓', () => find(false, next), 'Next match');
  prev.disabled = next.disabled = true;
  function find(backwards, control) {
    // Exclude our own labels from the page search.
    panel.style.display = 'none';
    try {
      const found = window.find(query, false, backwards, true);
      prev.disabled = next.disabled = !found;
      status.textContent = found ? '' : 'No matches';
    } finally {
      panel.style.display = '';
      (control.disabled ? start : control).focus({ preventScroll: true });
    }
  }
  for (const [action, label] of [['permissions', 'Site settings'], ['extensions', 'Manage extensions']]) {
    button(panel, label, async () => {
      if (await chrome.runtime.sendMessage({ siteControls: action }).catch(() => false)) close();
      else status.textContent = 'Couldn’t open settings.';
    });
  }
  const status = add(panel, 'output');
  for (const type of ['keydown', 'keyup', 'keypress']) {
    root.addEventListener(type, event => {
      event.stopPropagation();
      if (type !== 'keydown' || event.isComposing) return;
      if (event.key === 'Escape') close();
      if (event.key === 'Enter' && event.shiftKey && event.target === next && event.isTrusted) {
        event.preventDefault();
        if (location.href !== expected) return close();
        find(true, next);
      }
    });
  }
  document.documentElement.append(host);
  panel.showPopover();
  start.focus({ preventScroll: true });
}
