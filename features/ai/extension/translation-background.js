import { PROVIDERS, TRANSLATION_KEY, translationPreferences, providerRequest, updateTranslationPreferences } from './translation-provider.js';

export function installTranslation(api) {
  // The menu/command grants activeTab; opening settings never reads a page.
  const open = tab => {
    if (!Number.isInteger(tab?.id) || tab.incognito) return;
    void api.windows.create({ url: api.runtime.getURL(`translation.html?tab=${tab.id}`), type: 'popup', width: 480, height: 650 }).catch(() => {});
  };
  api.runtime.onInstalled?.addListener(() => {
    api.contextMenus?.remove('breezer-translate', () => {
      void api.runtime.lastError;
      api.contextMenus.create({ id: 'breezer-translate', title: 'Translate page…', contexts: ['page'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
    });
  });
  api.contextMenus?.onClicked.addListener((info, tab) => { if (info.menuItemId === 'breezer-translate') open(tab); });
  api.commands?.onCommand.addListener(command => {
    if (command === 'translate-page') void api.tabs.query({ active: true, lastFocusedWindow: true }).then(tabs => open(tabs[0]));
  });
  api.runtime.onConnect.addListener(ui => {
    if (ui.name !== 'breezer-translation-ui' || ui.sender?.id !== api.runtime.id || ui.sender?.tab?.incognito) return;
    let pageURL;
    try { pageURL = new URL(ui.sender.url); } catch { return; }
    const senderURL = new URL(pageURL); senderURL.search = ''; senderURL.hash = '';
    if (senderURL.href !== api.runtime.getURL('translation.html')) return;
    const tabId = Number(pageURL.searchParams.get('tab'));
    if (!Number.isInteger(tabId) || tabId < 0) return;
    let content, controller, prefs, languages, tabURL, closed = false, running = false, inFlight = null;
    let generation = 0, retryAt = 0, siteKey, excluded = false;
    const post = message => { if (!closed) { try { ui.postMessage(message); } catch {} } };
    const stop = () => { generation++; running = false; controller?.abort(); };
    const error = failure => {
      if (Number.isFinite(failure?.retryAt)) retryAt = Math.max(retryAt, failure.retryAt);
      post({ type: 'status', state: 'error', message: typeof failure === 'string' ? failure : failure.message, retryAt, ...(failure?.unavailable && { unavailable: true }) });
    };
    const unavailable = message => Object.assign(new Error(message), { unavailable: true });
    // Settings may change the provider or key while this window is open. Never
    // write a cached copy back; a provider change needs a fresh consent window.
    const currentPreferences = async () => {
      const stored = translationPreferences((await api.storage.local.get(TRANSLATION_KEY))[TRANSLATION_KEY]);
      if (stored.provider !== prefs.provider) throw unavailable('Translation settings changed. Open Translate page again.');
      return stored;
    };
    // Keep site choices separate from credentials and language preferences.
    // A change in another tab must also stop this window's active run.
    const blockSite = () => {
      if (excluded || closed) return;
      excluded = true;
      stop();
      content?.postMessage({ type: 'exclude' });
      post({ type: 'excluded' });
    };
    const siteChanged = (changes, area) => {
      if (area === 'local' && changes[siteKey]?.newValue === true) blockSite();
    };
    const init = (async () => {
      const tab = await api.tabs.get(tabId);
      if (tab.incognito || !/^https?:\/\//.test(tab.url)) throw new Error('Only regular HTTP and HTTPS pages can be translated. PDFs and browser pages are unsupported.');
      tabURL = tab.url;
      prefs = translationPreferences((await api.storage.local.get(TRANSLATION_KEY))[TRANSLATION_KEY]);
      post({ type: 'init', title: tab.title, origin: new URL(tabURL).origin, prefs: { ...prefs, apiKey: undefined }, provider: PROVIDERS[prefs.provider].name });
      siteKey = 'translation.excluded.' + new URL(tabURL).hostname.replace(/\.$/, '');
      if (closed) return;
      api.storage.onChanged?.addListener(siteChanged);
      if ((await api.storage.local.get(siteKey))[siteKey] === true) return blockSite();
      if (closed || excluded) return;
      const injected = await api.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', files: ['translation-content.js'] });
      if (closed || excluded) return;
      content = api.tabs.connect(tabId, { name: 'breezer-translation-page', documentId: injected[0].documentId });
      content.onMessage.addListener(message => {
        if (excluded) return;
        if (message.type === 'status') {
          if (['navigation', 'error'].includes(message.state)) stop();
          if (message.state === 'done' && !prefs.dynamic) running = false;
          post(message); return;
        }
        if (message.type !== 'batch' || !running || inFlight) return;
        const run = generation;
        const signal = controller.signal;
        inFlight = (async () => {
          const tab = await api.tabs.get(tabId);
          if (tab.url !== tabURL) throw new Error('Page changed. Open Translate page again.');
          if (run !== generation) return;
          const texts = await providerRequest(prefs, 'translate', { texts: message.texts, source: prefs.source, target: prefs.target, signal });
          if (run === generation) content.postMessage({ id: message.id, texts });
        })().catch(failure => {
          try { content.postMessage({ id: message.id, error: failure.message }); } catch {}
          if (run === generation) { stop(); error(failure); }
        }).finally(() => { inFlight = null; });
      });
      content.onDisconnect.addListener(() => {
        void api.runtime.lastError;
        content = null; stop();
        if (!excluded) error(unavailable('Page connection closed. Open Translate page again after navigation.'));
      });
    })().catch(failure => post({ type: 'status', state: 'error', unavailable: true, message: `${failure.message} Use the page context menu or translation shortcut to grant access.` }));
    let commands = Promise.resolve();
    ui.onMessage.addListener(message => {
      if (message.type === 'ping') return;
      // Abort immediately even when language discovery or a storage write is pending.
      if (message.type === 'restore' || message.type === 'cancel') { stop(); content?.postMessage({ type: message.type }); return; }
      if (message.type === 'exclude-site' && siteKey && !excluded) {
        stop();
        content?.postMessage({ type: 'restore' });
        void api.storage.local.set({ [siteKey]: true }).catch(error);
        return;
      }
      const requestedGeneration = generation;
      commands = commands.then(async () => {
        await init;
        if (closed || !prefs || requestedGeneration !== generation) return;
        if (message.type === 'allow-site' && excluded) {
          await api.storage.local.remove(siteKey);
          post({ type: 'allowed' });
          return;
        }
        if (excluded) return;
        if (!content) throw unavailable('Page connection closed. Open Translate page again after navigation.');
        if (Date.now() < retryAt && ['languages', 'start'].includes(message.type)) {
          error('Translation rate limit reached. Wait before retrying.');
          return;
        }
        if (message.type === 'languages') {
          prefs = { ...await currentPreferences(), source: prefs.source, target: prefs.target, dynamic: prefs.dynamic };
          if (!await api.permissions.contains({ origins: [PROVIDERS[prefs.provider].origin] })) throw new Error('Allow the translation provider connection first.');
          if (closed || requestedGeneration !== generation) return;
          languages = await providerRequest(prefs, 'languages');
          if (closed || requestedGeneration !== generation) return;
          post({ type: 'languages', languages }); return;
        }
        if (message.type !== 'start' || running) return;
        if (inFlight) await inFlight;
        if (closed || requestedGeneration !== generation) return;
        if (message.consent !== true) throw new Error('Confirm text sharing before translating.');
        if (!languages) throw new Error('Check provider languages before translating.');
        const source = message.source, target = message.target;
        if (!languages.some(l => l.code === target) || (source !== 'auto' && !languages.some(l => l.code === source && l.targets.includes(target))) || source === target) throw new Error('Choose a supported source and target language.');
        const tab = await api.tabs.get(tabId);
        if (tab.url !== tabURL) throw new Error('Page changed. Open Translate page again.');
        const run = generation;
        const provider = prefs.provider;
        prefs = await updateTranslationPreferences(api, current => {
          if (current.provider !== provider) throw unavailable('Translation settings changed. Open Translate page again.');
          return { ...current, source, target, dynamic: message.dynamic === true };
        });
        if (closed || run !== generation) return;
        if (!content) throw unavailable('Page connection closed. Open Translate page again after navigation.');
        controller = new AbortController(); generation++; running = true;
        try { content.postMessage({ type: 'start', dynamic: prefs.dynamic }); } catch {
          stop(); content = null;
          throw unavailable('Page connection closed. Open Translate page again after navigation.');
        }
        post({ type: 'status', state: 'loading', total: 0, message: 'Translating page…' });
      }).catch(failure => {
        if (!excluded || message.type === 'allow-site') error(failure);
      });
    });
    ui.onDisconnect.addListener(() => {
      closed = true; stop(); content?.disconnect();
      api.storage.onChanged?.removeListener(siteChanged);
    });
  });
}
