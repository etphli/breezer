// Fake chrome.* APIs for the launch and first-run setup page. Runs inside the page.
export function installFixture({ bridge, layout, local = {} }) {
  const fx = { local: structuredClone(local), session: {}, opened: [], updated: [], listeners: [], writes: [], launch: [] };
  window.fx = fx;
  const areaListeners = {};
  const area = (data, name) => ({
    onChanged: { addListener(fn) { (areaListeners[name] ||= []).push(fn); }, removeListener(fn) { const listeners = areaListeners[name] || []; const index = listeners.indexOf(fn); if (index >= 0) listeners.splice(index, 1); } },
    async get(keys) { const list = keys == null ? Object.keys(data) : [keys].flat(); return structuredClone(Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]))); },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: data[key], newValue: structuredClone(value) }; data[key] = structuredClone(value); }
      setTimeout(() => {
        for (const fn of areaListeners[name] || []) fn(structuredClone(changes));
        for (const fn of fx.listeners) fn(structuredClone(changes), name);
      }, 0);
    },
  });
  const event = () => { const list = []; return { list, addListener: (fn) => list.push(fn), removeListener() {} }; };
  const appearance = { layout, sidebarMode: 'expanded', theme: 'mint', colorMode: 'light', showBookmarks: true, bookmarkBarMode: 'newTab', sidebarWidth: 240, sidebarFontSize: 15, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true, alwaysShowSidebar: false, alwaysShowTopBar: true, sidebarAddressSearch: false, floatingBar: false, newTabComposer: false, themeCanRestore: true };
  fx.appearance = appearance;
  const prefs = fx.prefs = { 'helium.browser.vertical_right_aligned': false, 'helium.services.enabled': true, 'helium.services.user_consented': false };
  const prefChanges = event();
  const readPref = key => ({ key, type: 'BOOLEAN', value: prefs[key] });
  window.chrome = {
    runtime: {
      getURL: (path) => `${location.origin}/${path}`,
      onMessage: event(),
    },
    storage: { local: area(fx.local, 'local'), session: area(fx.session, 'session'),
      onChanged: { addListener: (fn) => fx.listeners.push(fn), removeListener() {} } },
    tabs: {
      async create(props) { fx.opened.push(props); return props; },
      async getCurrent() { return { id: 42 }; },
      async update(id, props) { fx.updated.push({ id, ...props }); return { id, ...props }; },
    },
    ...(bridge ? { settingsPrivate: {
      onPrefsChanged: prefChanges,
      getPref(key, callback) { callback(readPref(key)); },
      setPref(key, value, _pageId, callback) {
        prefs[key] = value;
        prefChanges.list.forEach(listener => listener([readPref(key)]));
        callback(true);
      },
    }, breezerPrivate: {
      async getAppearance() { return structuredClone(appearance); },
      async setAppearance(patch) { fx.writes.push(patch); Object.assign(appearance, patch); return structuredClone(appearance); },
      async beginLaunch() { fx.launch.push('begin'); return { epoch: 0 }; },
      async finishLaunch(stage) { fx.launch.push(stage); },
    } } : {}),
  };
}
