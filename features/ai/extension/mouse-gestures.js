export const prefix = 'breezer-mouse:';
export const defaults = { left: 'back', right: 'forward', up: 'top', down: 'bottom', middle: '', previous: '', next: '' };
export const actions = {
  '': 'Browser default', back: 'Go back', forward: 'Go forward', top: 'Scroll to top',
  bottom: 'Scroll to bottom', reload: 'Reload page', newTab: 'Open new tab', duplicate: 'Duplicate tab',
};

export function mouseSite(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password || !/^[a-z0-9._:-]+$/i.test(url.hostname)) return null;
  return url.protocol + '//' + url.hostname;
}

const id = 'breezer-mouse-gestures';
async function reconcile(api) {
  const keys = (await api.storage.local.getKeys()).filter(key => key.startsWith(prefix));
  const matches = [];
  for (const key of keys) {
    const site = key.slice(prefix.length);
    if (mouseSite(site) !== site) continue;
    const pattern = site + '/*';
    if (await api.permissions.contains({ origins: [pattern] })) matches.push(pattern);
    else await api.storage.local.remove(key); // A later grant for another tool must not reactivate gestures.
  }
  const filter = { ids: [id] };
  const [previous] = await api.scripting.getRegisteredContentScripts(filter);
  if (!matches.length) {
    if (previous) await api.scripting.unregisterContentScripts(filter);
    return;
  }
  const script = { id, matches, js: ['mouse-gestures-content.js'], runAt: 'document_start' };
  if (!previous) await api.scripting.registerContentScripts([script]);
  else if (previous.matches.length !== matches.length || matches.some(match => !previous.matches.includes(match))) {
    await api.scripting.updateContentScripts([script]);
  }
}

export function registerMouseGestures(api) {
  let pending = Promise.resolve();
  function refresh() {
    pending = pending.then(() => reconcile(api)).catch(error => console.warn('Mouse gestures', error));
  }
  api.runtime.onStartup?.addListener(refresh);
  api.runtime.onInstalled?.addListener(refresh);
  api.permissions?.onRemoved?.addListener(refresh);
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some(key => key.startsWith(prefix))) refresh();
  });
  api.runtime.onMessage.addListener((message, sender) => {
    const input = message?.mouseGesture;
    if (typeof input !== 'string' || !Object.hasOwn(defaults, input)) return;
    const site = mouseSite(sender.url);
    const tab = sender.tab;
    if (!site || sender.frameId !== 0 || !tab?.active ||
        tab.incognito || mouseSite(tab.url) !== site) return;
    const key = prefix + site;
    void api.storage.local.get(key).then(async prefs => {
      if (prefs[key]?.[input] !== message.action || !await api.permissions.contains({ origins: [site + '/*'] })) return;
      switch (message.action) {
        case 'back': return api.tabs.goBack(tab.id);
        case 'forward': return api.tabs.goForward(tab.id);
        case 'reload': return api.tabs.reload(tab.id);
        case 'newTab':
          if (await api.breezerPrivate?.showFloatingBar?.(tab.id)) return;
          return api.tabs.create({ windowId: tab.windowId, openerTabId: tab.id });
        case 'duplicate': return api.tabs.duplicate(tab.id);
      }
    }).catch(() => {}); // No history entry, or the tab closed.
  });
}
