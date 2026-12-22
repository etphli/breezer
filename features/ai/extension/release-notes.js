import { RELEASE_PAGE_VERSION } from './release-info.js';
import { SETUP_KEY, SETUP_PATH } from './setup-state.js';
import { STORE_KEY, defaultStore, normalizeStore } from './workspace-store.js';
export const RELEASE_SEEN_KEY = 'breezer.releaseNotesSeen';
// Saved by earlier versions; any of these means the profile has been used before.
// 1.0 saved only the workspace, so a v1.0 profile may have nothing else.
const EARLIER_USE_KEYS = ['settings.onboarding.v1', 'breezerProfile', STORE_KEY];

const NEW_TAB = /^chrome:\/\/(newtab|new-tab-page)\/?$/;

// The workspace is written only when it changes, but an untouched default store
// (whatever its rev) is not a sign of earlier use.
const untouchedStore = (value) => {
  const strip = (store) => JSON.stringify({ ...store, rev: 0 });
  return strip(normalizeStore(value)) === strip(defaultStore());
};
const usedBefore = (key, value) => value !== undefined && !(key === STORE_KEY && untouchedStore(value));

// A brand-new profile gets the setup guide instead of the release notes. Its notes
// version is recorded at the same time, so the notes page doesn't follow later.
export function installReleaseNotes(api) {
  if (!api?.runtime?.getURL || !api?.windows?.getAll || !api?.tabs?.create || !api?.storage?.local) return;
  const notesUrl = api.runtime.getURL('whats-new.html');
  const setupUrl = api.runtime.getURL(SETUP_PATH);
  let pending, again = false;
  async function show() {
    if (api.extension?.inIncognitoContext) return;
    const saved = await api.storage.local.get([RELEASE_SEEN_KEY, SETUP_KEY, ...EARLIER_USE_KEYS]);
    const seen = saved[RELEASE_SEEN_KEY];
    if (typeof seen === 'string' && seen.replace(/\.\d+$/, '.0') === RELEASE_PAGE_VERSION) return;
    const firstRun = seen === undefined && saved[SETUP_KEY] === undefined && !EARLIER_USE_KEYS.some(key => usedBefore(key, saved[key]));
    const windows = await api.windows.getAll({ windowTypes: ['normal'] });
    const window = windows.find(value => !value.incognito && value.type === 'normal');
    if (!window) return;
    const url = firstRun ? setupUrl : notesUrl;
    const tabs = await api.tabs.query({ url: url.split('#')[0] });
    if (!tabs.some(tab => !tab.incognito && (!firstRun || tab.url === setupUrl))) {
      // Setup takes over the blank tab a new profile starts with, and turns back into it.
      const [only, ...others] = firstRun ? await api.tabs.query({ windowId: window.id }) : [];
      if (only && !others.length && NEW_TAB.test(only.pendingUrl || only.url)) await api.tabs.update(only.id, { url });
      else await api.tabs.create({ windowId: window.id, url, active: true });
    }
    await api.storage.local.set(firstRun
      ? { [RELEASE_SEEN_KEY]: RELEASE_PAGE_VERSION, [SETUP_KEY]: { step: 'welcome', completed: false } }
      : { [RELEASE_SEEN_KEY]: RELEASE_PAGE_VERSION });
  }
  // A trigger during a check (a window opening, say) may need what that check
  // already read past, so it queues exactly one more check after it.
  const check = () => {
    if (pending) { again = true; return pending; }
    pending = (async () => {
      do {
        again = false;
        await show().catch(() => {});
      } while (again);
    })().finally(() => { pending = null; });
    return pending;
  };
  api.runtime.onStartup?.addListener(check);
  api.runtime.onInstalled?.addListener(check);
  api.windows.onCreated?.addListener(check);
  void check();
  return { check };
}
