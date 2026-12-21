const menus = {
  'breezer-reading-reader': 'Open reader',
  'breezer-reading-hide': 'Hide an element…',
  'breezer-reading-settings': 'Darkening and hidden elements…',
};
const scriptId = 'breezer-reading-automatic';
export const patterns = ['http://*/*', 'https://*/*'];
const file = 'reading-tools-content.js';
export const allowedPrefix = 'breezer-reading-allowed:';
const hiddenPrefix = 'breezer-reading-hidden:';
const dark = 'breezer-reading-dark';
export const automaticDark = 'breezer-reading-automatic-dark';

function sitePattern(key) {
  const site = key.slice(hiddenPrefix.length);
  if (!/^https?:\/\/[^/*]+$/.test(site)) return null;
  return site + '/*';
}

// Keep the default navigation path empty. Chromium persists registrations
// across worker restarts and runs them only in matching top-level documents.
async function reconcile(api) {
  // Host permissions are shared with other tools. Only explicit reading
  // approval may register automatic rules, even after another tool gets access.
  const local = api.storage.local;
  const keys = await local.getKeys();
  const sites = keys.filter(key => key.startsWith(allowedPrefix));
  const prefs = await local.get([dark, automaticDark, ...sites]);
  const automatic = prefs[automaticDark] === true && prefs[dark] === true &&
    await api.permissions.contains({ origins: patterns });
  if (prefs[automaticDark] && !automatic) await local.remove(automaticDark);
  const matches = [];
  const stored = new Set(keys);
  for (const key of sites) {
    const hidden = hiddenPrefix + key.slice(allowedPrefix.length);
    const pattern = sitePattern(hidden);
    if (!stored.has(hidden) || prefs[key] !== true || !pattern ||
        !(automatic || await api.permissions.contains({ origins: [pattern] }))) {
      await local.remove(key);
    } else if (!automatic) matches.push(pattern);
  }
  if (automatic) matches.push(...patterns);
  const filter = { ids: [scriptId] };
  const [existing] = await api.scripting.getRegisteredContentScripts(filter);
  if (!matches.length) {
    if (existing) await api.scripting.unregisterContentScripts(filter);
    return;
  }
  if (existing && existing.matches.length === matches.length && existing.matches.every(match => matches.includes(match))) return;
  const script = { id: scriptId, matches, js: [file], runAt: 'document_end' };
  if (existing) await api.scripting.updateContentScripts([script]);
  else await api.scripting.registerContentScripts([script]);
}

export function registerReadingTools(api) {
  let pending = Promise.resolve();
  const refresh = () => {
    pending = pending.then(() => reconcile(api)).catch(error => console.warn('Reading tools registration', error));
  };
  api.runtime.onStartup?.addListener(refresh);
  api.permissions?.onAdded?.addListener(refresh);
  api.permissions?.onRemoved?.addListener(refresh);
  api.runtime.onMessage?.addListener((message, sender, reply) => {
    const action = message?.readingAccess;
    if (!['status', 'site', 'dark'].includes(action) || sender.frameId !== 0 ||
        !sender.tab || sender.tab.incognito || !/^https?:\/\//.test(sender.url)) return;
    const { protocol, hostname } = new URL(sender.url);
    const site = protocol + '//' + hostname;
    if (hostname.includes('*')) return;
    // Always derive the scope from the sending document, never page input.
    const allowed = allowedPrefix + site;
    void api.storage.local.get([automaticDark, allowed]).then(async prefs => {
      const all = prefs[automaticDark] === true && await api.permissions.contains({ origins: patterns });
      const here = prefs[allowed] === true && await api.permissions.contains({ origins: [site + '/*'] });
      if ((action === 'dark' && !all) || (action === 'site' && !here)) {
        const url = api.runtime.getURL('reading-tools-access.html') + '#' +
          (action === 'dark' ? 'dark' : encodeURIComponent(site));
        await api.tabs.create({ url, openerTabId: sender.tab.id, windowId: sender.tab.windowId });
      }
      reply({ all, here });
    }).catch(() => reply(null));
    return true;
  });
  api.runtime.onInstalled.addListener(() => {
    refresh();
    for (const [id, title] of Object.entries(menus)) {
      api.contextMenus.remove(id, () => {
        void api.runtime.lastError;
        api.contextMenus.create({ id, title, contexts: ['page', 'selection', 'image', 'link'], documentUrlPatterns: patterns });
      });
    }
  });
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    // Chromium can remove overlapping grants together. Revoke this tool's
    // registration only, leaving shared site access to browser settings.
    if (Object.keys(changes).some(key => key === dark || key === automaticDark ||
        key.startsWith(hiddenPrefix) || key.startsWith(allowedPrefix))) refresh();
  });
  api.contextMenus.onClicked.addListener(({ menuItemId, pageUrl, frameId }, tab) => {
    if (!Object.hasOwn(menus, menuItemId) || !tab?.active || tab.incognito || frameId > 0 ||
        !Number.isInteger(tab.id) || pageUrl !== tab.url || !/^https?:\/\//.test(tab.url)) return;
    void api.scripting.executeScript({ target: { tabId: tab.id }, files: [file], world: 'ISOLATED' })
      .then(([frame]) => api.tabs.sendMessage(tab.id, { breezerReading: menuItemId, pageUrl }, { documentId: frame.documentId }))
      .catch(() => {}); // Closed tab, protected document or intervening navigation.
  });
}
