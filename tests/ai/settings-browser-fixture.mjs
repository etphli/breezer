// Shared deterministic API fixture for Settings walkthroughs and visual coverage.
export function installFixture({ colorMode, theme, initialLocal = {}, browserPreferences = false }) {
  const load = (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  const fx = { local: load('fx-local', initialLocal), appearance: load('fx-appearance', null), calls: [], ports: {}, listeners: [] };
  fx.context = { enabled: false, providerConsent: false, sites: [], habits: [], suggestions: [], retentionDays: 7 };
  fx.providers = [{ id: 'codex', available: true, authenticated: true, models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  ] }];
  fx.appearance ??= { layout: 'sidebar', sidebarMode: 'expanded', theme, colorMode, showBookmarks: true, sidebarWidth: 240, sidebarFontSize: 15, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true, alwaysShowSidebar: false, alwaysShowTopBar: true };
  window.fx = fx;
  const save = () => { localStorage.setItem('fx-local', JSON.stringify(fx.local)); localStorage.setItem('fx-appearance', JSON.stringify(fx.appearance)); };
  const areaListeners = new Map();
  const area = (data, name) => ({
    onChanged: {
      addListener(fn) { if (!areaListeners.has(name)) areaListeners.set(name, new Set()); areaListeners.get(name).add(fn); },
      removeListener(fn) { areaListeners.get(name)?.delete(fn); },
    },
    async get(keys) { const list = keys == null ? Object.keys(data) : [keys].flat(); return structuredClone(Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]))); },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: data[key], newValue: structuredClone(value) }; data[key] = structuredClone(value); }
      save();
      setTimeout(() => {
        for (const fn of areaListeners.get(name) || []) fn(structuredClone(changes));
        for (const fn of fx.listeners) fn(structuredClone(changes), name);
      }, 0);
    },
    async remove(key) {
      const changes = { [key]: { oldValue: data[key] } };
      delete data[key];
      save();
      setTimeout(() => {
        for (const fn of areaListeners.get(name) || []) fn(structuredClone(changes));
        for (const fn of fx.listeners) fn(structuredClone(changes), name);
      }, 0);
    },
  });
  const event = () => { const list = []; return { list, addListener: (fn) => list.push(fn), removeListener() {} }; };
  window.chrome = {
    runtime: {
      getURL: (path) => `${location.origin}/${path}`,
      getManifest: () => ({ version: '1.1.0' }),
      onMessage: event(),
      async sendNativeMessage(host, message) {
        fx.calls.push(['sendNativeMessage', host, message]);
        if (fx.failModelDiscovery) throw new Error('Fixture helper disconnected');
        return { type: 'status', providers: structuredClone(fx.providers) };
      },
      connect({ name }) {
        const port = { name, sent: [], onMessage: event(), onDisconnect: event(), postMessage(message) { this.sent.push(message); }, disconnect() {} };
        port.reply = (message) => port.onMessage.list.forEach((fn) => fn(structuredClone(message)));
        fx.ports[name] = port;
        if (name === 'breezer-context-settings') port.postMessage = (message) => {
          if (message.type === 'configure') {
            Object.assign(fx.context, { enabled: message.enabled, sites: message.enabled ? message.sites : [], providerConsent: false });
            if (!message.enabled) Object.assign(fx.context, { habits: [], suggestions: [] });
          }
          if (message.type === 'consent') fx.context.providerConsent = message.consent;
          if (message.type === 'clear') Object.assign(fx.context, { habits: [], suggestions: [] });
          setTimeout(() => port.reply({ id: message.id, ok: true, value: structuredClone(fx.context) }), 0);
        };
        if (name === 'breezer-organato-settings') port.postMessage = (message) => setTimeout(() => port.reply({ id: message.id, ok: true, value: { connected: false, dashboardEnabled: true, enabled: true, allowAI: true } }), 0);
        if (name === 'breezer-updates') port.postMessage = (message) => setTimeout(() => port.reply({ id: message.id, ok: true, value: { available: false, notice: 'Breezer is up to date.' } }), 0);
        return port;
      },
    },
    storage: { local: area(fx.local, 'local'), session: area({}, 'session'), onChanged: {
      addListener: (fn) => fx.listeners.push(fn),
      removeListener: (fn) => { fx.listeners = fx.listeners.filter(listener => listener !== fn); },
    } },
    tabs: {
      async query() { return [{ index: 0, windowId: 1 }]; },
      async getCurrent() { return { id: 42, index: 0, windowId: 1 }; },
      async create(props) { fx.calls.push(['tabs.create', props]); return props; },
      async update(id, props) { fx.calls.push(['tabs.update', id, props]); return { id, ...props }; },
    },
    breezerPrivate: {
      async getAppearance() { return structuredClone(fx.appearance); },
      async setAppearance(patch) { fx.calls.push(['setAppearance', patch]); Object.assign(fx.appearance, patch); save(); return structuredClone(fx.appearance); },
    },
  };
  if (browserPreferences) {
    fx.nativePrefs = load('fx-native-prefs', {
      'session.restore_on_startup': { type: 'NUMBER', value: 5 },
      'download.prompt_for_download': { type: 'BOOLEAN', value: false },
      'search.suggest_enabled': { type: 'BOOLEAN', value: false, enforcement: 'ENFORCED' },
      'helium.global_privacy_control': { type: 'BOOLEAN', value: true },
    });
    fx.searchEngines = { engines: [{ id: 'g', name: 'Google' }, { id: 'd', name: 'DuckDuckGo' }], selected: load('fx-default-engine', 'g'), managed: false };
    fx.zoom = 1;
    const listeners = event();
    const read = key => ({ ...fx.nativePrefs[key], key });
    fx.setNativePref = (key, value) => {
      fx.nativePrefs[key].value = value;
      localStorage.setItem('fx-native-prefs', JSON.stringify(fx.nativePrefs));
      for (const fn of listeners.list) fn([read(key)]);
    };
    Object.assign(chrome.breezerPrivate, {
      async getSearchEngines() { return structuredClone(fx.searchEngines); },
      async setSearchEngine(id) {
        fx.searchEngines.selected = id;
        localStorage.setItem('fx-default-engine', JSON.stringify(id));
        return structuredClone(fx.searchEngines);
      },
    });
    chrome.settingsPrivate = {
      onPrefsChanged: listeners,
      getPref(key, callback) { callback(read(key)); },
      setPref(key, value, _page, callback) {
        if (fx.failPreference === key) { callback(false); return; }
        fx.setNativePref(key, value);
        callback(true);
      },
      getDefaultZoom(callback) { callback(fx.zoom); },
      setDefaultZoom(value, callback) { fx.zoom = value; callback(true); },
    };
  }
}
