// Mute Site: silence every tab on a website, including tabs opened later and
// after a restart. Enforcement uses only tab URLs from the tabs API; it never
// reads page content or needs host access.
export const MUTED_SITES_KEY = 'breezer.media.mutedSites';
export const SITE_MUTE_MESSAGE = 'breezer.media.site-mute';
// Tabs this feature muted, or that the user unmuted while on a muted site
// ('!' prefix). Session storage keeps the record across worker restarts.
const OWNED_KEY = 'breezer.media.siteMutedTabs';
const LIMIT = 500;

export function siteOf(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && parsed.hostname ? parsed.hostname : '';
  } catch {
    return '';
  }
}

export function normalizeSites(value) {
  if (!Array.isArray(value)) return [];
  const sites = value.filter(site => typeof site === 'string' && site && siteOf('https://' + site) === site);
  return [...new Set(sites)].sort().slice(0, LIMIT);
}

export async function readMutedSites(storage) {
  return new Set(normalizeSites((await storage.get(MUTED_SITES_KEY))[MUTED_SITES_KEY]));
}

// Returns the site that changed. Sidebars in several windows and the worker
// share the extension origin, so one Web Lock orders their read-modify-write
// and no change is lost. Content scripts ask the worker instead of writing.
export async function setSiteMuted(storage, url, muted, { locks = globalThis.navigator?.locks } = {}) {
  const site = siteOf(url);
  if (!site) throw new Error('Only websites can be muted.');
  const change = async () => {
    const sites = await readMutedSites(storage);
    if (muted ? sites.has(site) : !sites.has(site)) return site;
    if (muted) {
      if (sites.size >= LIMIT) throw new Error('Unmute another site first.');
      sites.add(site);
    } else {
      sites.delete(site);
    }
    if (sites.size) await storage.set({ [MUTED_SITES_KEY]: [...sites].sort() });
    else await storage.remove(MUTED_SITES_KEY);
    return site;
  };
  return locks?.request ? locks.request(MUTED_SITES_KEY, change) : change();
}

export function registerSiteMute(api) {
  const local = api.storage?.local;
  const session = api.storage?.session;
  if (!local?.onChanged || !session || !api.tabs?.onUpdated || !api.tabs.update) return;
  let sites;
  let owned;
  let queue = Promise.resolve();
  const run = task => { queue = queue.then(task).catch(() => { sites = owned = undefined; }); return queue; };
  async function load() {
    sites ??= await readMutedSites(local);
    owned ??= { ...(await session.get(OWNED_KEY))[OWNED_KEY] };
  }
  const idle = () => sites && owned && !sites.size && !Object.keys(owned).length;
  async function save() {
    if (Object.keys(owned).length) await session.set({ [OWNED_KEY]: owned });
    else await session.remove(OWNED_KEY);
  }
  // A tab can close or be replaced mid-sweep; skip it and keep going.
  const setMuted = (id, muted) => api.tabs.update(id, { muted }).then(() => true, () => false);
  async function apply(tabs) {
    await load();
    let changed = false;
    for (const tab of tabs) {
      if (!Number.isInteger(tab?.id) || tab.id < 0 || tab.incognito !== false) continue;
      const site = siteOf(tab.pendingUrl || tab.url);
      const record = owned[tab.id];
      if (site && sites.has(site)) {
        if (record === '!' + site) continue; // The user chose to hear this tab.
        if (!tab.mutedInfo?.muted) {
          if (!await setMuted(tab.id, true)) continue;
          owned[tab.id] = site;
          changed = true;
        } else if (record && record !== site) {
          // Still muted by this feature from an earlier site, or muted again
          // by the user after an exemption, which is theirs to undo.
          if (record.startsWith('!')) delete owned[tab.id];
          else owned[tab.id] = site;
          changed = true;
        }
      } else if (record) {
        if (!record.startsWith('!') && tab.mutedInfo?.muted) {
          await setMuted(tab.id, false);
        }
        delete owned[tab.id];
        changed = true;
      }
    }
    if (changed) await save();
  }
  async function sweep(filter) {
    await load();
    if (!sites.size && !Object.keys(owned).length) return;
    const tabs = await api.tabs.query({});
    await apply(filter ? tabs.filter(filter) : tabs);
  }
  async function forget(id) {
    await load();
    if (!(id in owned)) return;
    delete owned[id];
    await save();
  }

  local.onChanged.addListener(changes => {
    if (!changes[MUTED_SITES_KEY]) return;
    const before = new Set(normalizeSites(changes[MUTED_SITES_KEY].oldValue));
    const after = new Set(normalizeSites(changes[MUTED_SITES_KEY].newValue));
    const affected = new Set([...before, ...after].filter(site => before.has(site) !== after.has(site)));
    run(async () => {
      sites = after;
      await sweep(tab => affected.has(siteOf(tab.url)) || tab.id in owned);
    });
  });
  api.tabs.onCreated?.addListener(tab => {
    if (!idle()) run(() => apply([tab]));
  });
  api.tabs.onUpdated.addListener((id, change, tab) => {
    if (idle() || (!change.url && !change.mutedInfo)) return;
    run(async () => {
      if (change.url) return apply([tab]);
      await load();
      const site = siteOf(tab.url);
      // A tab unmuted elsewhere stays audible until it leaves the site.
      if (!change.mutedInfo.muted && owned[id] === site && sites.has(site)) {
        owned[id] = '!' + site;
        await save();
      }
    });
  });
  api.tabs.onRemoved?.addListener(id => { if (!idle()) run(() => forget(id)); });
  api.tabs.onReplaced?.addListener((added, removed) => {
    if (idle()) return;
    run(async () => {
      await forget(removed);
      const tab = await api.tabs.get(added).catch(() => null);
      if (tab) await apply([tab]);
    });
  });
  api.runtime.onStartup?.addListener(() => run(() => sweep()));
  api.runtime.onInstalled?.addListener(() => run(() => sweep()));

  // The media panel asks from the page's isolated world. Accept only the
  // top-level live document of a regular website tab in this profile.
  api.runtime.onMessage?.addListener((message, sender, respond) => {
    if (message?.type !== SITE_MUTE_MESSAGE || typeof message.muted !== 'boolean') return;
    const { tab, url } = sender;
    if (!sender.id || sender.id !== api.runtime.id || sender.frameId !== 0 || sender.documentLifecycle !== 'active' ||
        !Number.isInteger(tab?.id) || tab.id < 0 || tab.incognito !== false || url !== tab.url || !siteOf(url)) return;
    try {
      if (sender.origin !== new URL(url).origin) return;
    } catch { return; }
    setSiteMuted(local, url, message.muted).then(site => respond({ site }), error => respond({ error: error.message }));
    return true;
  });
}
