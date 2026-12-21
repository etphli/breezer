import { openCompact, toggleCompact } from './compact-window.js';
export { toggleCompact };

// Only remove known advertising parameters. Re-serializing URLSearchParams
// changes escaping, repeated fields and flag-only arguments on real links.
const tracking = /^(?:utm_(?:source|medium|campaign|term|content|id|source_platform|creative_format|marketing_tactic)|gclid|dclid|fbclid|msclkid|twclid|ttclid|gbraid|wbraid|mc_cid|mc_eid|igshid|igsh)$/i;
const signed = /^(?:signature|sig|x-amz-signature|x-goog-signature|oauth_signature|policy)$/i;

export function cleanLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || !value.includes('?')) return value;
  const hash = value.indexOf('#');
  const start = value.indexOf('?');
  if (hash !== -1 && hash < start) return value;
  const suffix = hash < 0 ? '' : value.slice(hash);
  const fields = value.slice(start + 1, hash < 0 ? undefined : hash).split('&');
  const keep = [];
  for (const field of fields) {
    let name;
    try { name = decodeURIComponent(field.split('=', 1)[0]); } catch { return value; }
    if (signed.test(name)) return value;
    if (!tracking.test(name)) keep.push(field);
  }
  if (keep.length === fields.length) return value;
  return value.slice(0, start) + (keep.length ? '?' + keep.join('&') : '') + suffix;
}

const web = ['http://*/*', 'https://*/*'];
const openId = 'breezer-compact-link';
const moveId = 'breezer-compact-toggle';
const copyId = 'breezer-clean-link';

export function registerLinkActions(api) {
  api.runtime.onInstalled.addListener(() => {
    for (const item of [
      { id: openId, title: 'Open link in compact window', contexts: ['link'], targetUrlPatterns: web },
      { id: moveId, title: 'Switch between compact and full window', contexts: ['page'] },
      { id: copyId, title: 'Copy clean link', contexts: ['link'], targetUrlPatterns: web },
    ]) {
      api.contextMenus.remove(item.id, () => {
        void api.runtime.lastError;
        api.contextMenus.create({ ...item, documentUrlPatterns: web });
      });
    }
  });
  api.commands.onCommand.addListener((command, tab) => {
    if (command === moveId) void toggleCompact(api, tab).catch(() => {});
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.active || tab.incognito || info.pageUrl !== tab.url) return;
    if (info.menuItemId === moveId) {
      void toggleCompact(api, tab).catch(() => {});
      return;
    }
    if (!/^https?:\/\//i.test(info.linkUrl)) return;
    if (info.menuItemId === openId) {
      return openCompact(api, info.linkUrl, {
        windowId: tab.windowId, index: tab.index + 1, sourceId: tab.id,
      }).catch(() => {});
    } else if (info.menuItemId === copyId) {
      void api.scripting.executeScript({
        target: { tabId: tab.id },
        args: [tab.url, cleanLink(info.linkUrl)],
        func: async (expected, text) => {
          if (location.href !== expected || document.hidden) return;
          let copied = false;
          try {
            await navigator.clipboard.writeText(text);
            copied = true;
          } catch { /* Permission denied or insecure context. */ }
          const note = document.createElement('div');
          note.setAttribute('role', 'status');
          note.style.cssText = 'position:fixed;z-index:2147483647;bottom:24px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:10px;background:Canvas;color:CanvasText;box-shadow:0 2px 14px #0003;font:14px system-ui;pointer-events:none';
          note.textContent = copied ? 'Link copied' : 'Couldn’t access the clipboard';
          document.documentElement.append(note);
          setTimeout(() => note.remove(), 2200);
        },
      }).catch(() => {});
    }
  });
}
