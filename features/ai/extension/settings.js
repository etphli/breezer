import { createPortChannel, el, mountStoredToggle, mountUpdates, setRadioValue, wireRadioGroup } from './settings-controls.js';
export { mountUpdates };
import { localStorageChanges } from './storage-events.js';
import { readExperiments, watchExperiments } from './experiment-preferences.js';
// Full-page settings route: workspace.html#/settings/<category>. Layout and theme go through
// chrome.breezerPrivate (native prefs); spaces and tab behavior live in the workspace store.
import {
  APPEARANCE_REV_KEY, MAX_SPACES, STORE_KEY, TONES, TONE_NAMES,
  addSpace, moveSpace, normalizeAppearance, normalizeStore, removeSpace, renameSpace, setPrefs, setSpaceTone,
  tabPreference, validateAppearancePatch,
} from './workspace-store.js';
import { mountPasswords } from './passwords.js';
import { mountUsageSettings } from './usage-settings.js';
import { mountContextSettings } from './context-settings.js';
import { mountOnboarding } from './settings-onboarding.js';
import { mountTabCost } from './tab-cost.js';
import { mountSettingsNav } from './settings-nav.js';
import { mountBrowserControls } from './browser-settings.js';
import { assistantState, findAccounts, mountAccounts, mountInstaller, readyAssistant, USAGE_NOTICE } from './assistant-component.js';
import { mountSearchSettings } from './assistant-search.js';
import { HAS_APP_UPDATER, HAS_NATIVE_HELPER, NATIVE_HOST, PLATFORM } from './platform.js';
import { MODEL_KEY, rememberModel, connectedModel, modelProviders, preferredModel, providerLabel, selectModel } from './model-catalog.js';
import { DASHBOARD_ENABLED_KEY } from './dashboard-preference.js';
import { THEME_LOOKS } from './panel-theme.js';
import { ARTWORK_KEY, LOOK_UNDO_KEY, applyThemeColor, applyThemeLook, cancelThemeLook, readThemeLook } from './browser-theme.js';

// Settings owned by feature modules. Each entry names an empty container in preferences.html
// and loads a function called as mount({ container, api }). It may be async and may return
// { dispose }, which runs on pagehide. Categories marked data-optional stay out of the
// navigation and search until their container has content. Search indexes the rendered
// headings, .setting-row labels and descriptions, buttons and data-search-terms.
//   { container: 'sync-settings', load: () => import('./sync-settings.js').then((m) => m.mountSyncSettings) }
export const FEATURE_MOUNTS = Object.freeze([
  { container: 'sync-settings', load: () => import('./sync-settings.js').then((m) => m.mountSyncSettings) },
  { container: 'translation-settings', load: () => import('./translation-settings.js').then((m) => m.mountTranslationSettings) },
  { container: 'experiments-settings', load: () => import('./experiment-settings.js').then((m) => m.mountExperimentSettings) },
]);

const $ = (id) => document.getElementById(id);
const FIELD_LABELS = {
  floatingBar: 'floating bar for New Tab',
  layout: 'tab layout', sidebarMode: 'sidebar behavior', theme: 'theme',
  colorMode: 'appearance', showBookmarks: 'bookmarks bar', bookmarkBarMode: 'bookmarks bar', sidebarWidth: 'sidebar width',
  sidebarFontSize: 'sidebar font size', centeredAddressBar: 'centered address bar',
  minimalUrl: 'minimal URL', showLoadProgress: 'loading progress',
  frameless: 'frameless mode', alwaysShowSidebar: 'sidebar visibility',
  alwaysShowTopBar: 'top bar visibility',
};
const FIELD_ERRORS = {
  floatingBar: 'tabs-error',
  layout: 'layout-error', sidebarMode: 'layout-error', sidebarWidth: 'layout-error',
  showBookmarks: 'layout-error', bookmarkBarMode: 'layout-error', theme: 'theme-error', colorMode: 'theme-error',
  sidebarFontSize: 'typography-error', centeredAddressBar: 'address-error',
  minimalUrl: 'address-error', showLoadProgress: 'address-error', frameless: 'frameless-error',
  alwaysShowSidebar: 'frameless-error', alwaysShowTopBar: 'frameless-error',
};
const VALUE_LABELS = { sidebar: 'Sidebar', top: 'Top', expanded: 'Expanded', compact: 'Compact', autoHide: 'Auto-hide', system: 'System', light: 'Light', dark: 'Dark', true: 'On', false: 'Off', ...TONE_NAMES };

function showError(id, message) {
  const node = $(id);
  node.textContent = message || '';
  node.hidden = !message;
}

const errorText = (error) => (error instanceof Error ? error.message : String(error || 'Something went wrong.'));

// Older components render a heading followed by loose content. Keep the heading and its
// leading notes above, and put the rest in a rounded group like the other settings.
export function groupSection(container) {
  const section = container?.querySelector('.settings-section');
  if (!section || section.querySelector('.setting-group')) return;
  const group = el('div', 'setting-group panel');
  let leading = true;
  for (const child of [...section.children]) {
    if (child.tagName === 'H2') continue;
    if (leading && child.matches('.section-note')) continue;
    leading = false;
    group.append(child);
  }
  section.append(group);
}

async function mountFeatures(api, appearanceReady, assistant) {
  await Promise.all(FEATURE_MOUNTS.map(async ({ container, load }) => {
    const node = $(container);
    if (!node) return;
    const loading = el('p', 'section-note', { role: 'status', text: 'Loading settings…' });
    node.replaceChildren(loading);
    try {
      const handle = await (await load())({ container: node, api, appearanceReady, assistant: Boolean(assistant) });
      loading.remove();
      if (typeof handle?.dispose === 'function') addEventListener('pagehide', () => handle.dispose(), { once: true });
    } catch (failure) {
      // One feature failing to load must not take the rest of Settings with it.
      node.replaceChildren();
      console.error(`Settings: ${container} failed to load.`, failure);
    }
  }));
}

function mountModelSettings(api, assistant) {
  const section = $('model-settings');
  const page = section.closest('.settings-page');
  const select = $('default-ai-model');
  const refresh = $('refresh-ai-models');
  const status = $('model-settings-status');
  const error = $('model-settings-error');
  const accounts = mountAccounts($('assistant-accounts-list'), { check: () => discover() });
  $('assistant-accounts-note').textContent = USAGE_NOTICE;
  $('assistant-accounts').hidden = false;
  const changes = localStorageChanges(api);
  const key = value => value ? `${value.provider}:${value.model}` : '';
  let saved, providers = [], choices = new Map(), loading = false, saving = false, unavailable = false, disposed = false;

  function render() {
    const automatic = connectedModel(providers, selectModel(providers, null));
    const option = (value, text) => el('option', '', { value, text });
    choices = new Map();
    const groups = [option('', 'Automatic')];
    for (const provider of providers) {
      if (!provider.available || !provider.authenticated || !provider.models.length) continue;
      const group = el('optgroup', '', { label: providerLabel(provider.id) });
      for (const model of provider.models) {
        const value = { provider: provider.id, model: model.id };
        choices.set(key(value), value);
        group.append(option(key(value), model.label || model.id));
      }
      groups.push(group);
    }
    const missing = saved && !choices.has(key(saved));
    if (missing) {
      const item = option(key(saved), 'Saved model unavailable');
      item.disabled = true;
      groups.push(item);
    }
    select.replaceChildren(...groups);
    select.value = key(saved);
    select.disabled = saved === undefined || loading || saving || (!choices.size && !saved);
    refresh.disabled = loading;
    const label = automatic?.model.label || automatic?.model.id;
    status.textContent = loading ? 'Checking connected accounts…'
      : unavailable ? 'Couldn’t load models. Try refreshing.'
      : !choices.size ? 'Connect an account above, then check again.'
      : missing ? `Using ${label} until your saved model is available.`
      : !saved ? `Automatic uses ${label}.` : '';
  }

  async function discover() {
    if (loading || disposed) return;
    loading = true;
    render();
    accounts.busy();
    try {
      const found = await findAccounts(api, assistant);
      providers = modelProviders(found);
      unavailable = false;
      if (!disposed) accounts.show(found);
    } catch {
      unavailable = true;
      if (!disposed) accounts.show(null);
    } finally {
      loading = false;
      if (!disposed) render();
    }
  }

  const changed = values => {
    if (!(MODEL_KEY in values)) return;
    saved = preferredModel(values[MODEL_KEY].newValue);
    render();
  };
  changes.addListener(changed);
  void api.storage.local.get(MODEL_KEY).then(values => {
    if (disposed || saved !== undefined) return;
    saved = preferredModel(values[MODEL_KEY]);
    render();
  }).catch(() => { if (!disposed) error.textContent = 'Couldn’t read your saved model choice.'; });
  select.addEventListener('change', async () => {
    const value = choices.get(select.value) ?? null;
    const previous = saved;
    saving = true;
    select.disabled = true;
    error.textContent = '';
    try {
      await api.storage.local.set({ [MODEL_KEY]: value });
      if (saved === previous) saved = value;
      if (key(saved) === key(value)) rememberModel(api, connectedModel(providers, value));
    } catch {
      if (!disposed) error.textContent = 'Couldn’t save your model choice. Try again.';
    } finally {
      saving = false;
      if (!disposed) render();
    }
  });
  refresh.addEventListener('click', () => void discover());
  const observer = new MutationObserver(loadWhenShown);
  function loadWhenShown() {
    if (page.hidden) return;
    observer.disconnect();
    void discover();
  }
  observer.observe(page, { attributes: true, attributeFilter: ['hidden'] });
  section.hidden = false;
  render();
  loadWhenShown();
  window.addEventListener('pagehide', () => {
    disposed = true;
    observer.disconnect();
    changes.removeListener(changed);
  }, { once: true });
}

function mountAutomation(api) {
  const key = 'breezerBrowserControlEnabled';
  const input = $('automation-enabled');
  const error = $('automation-error');
  let revision = 0;
  const apply = value => {
    input.checked = value !== false;
    input.disabled = false;
    error.hidden = true;
  };
  localStorageChanges(api).addListener(changes => {
    if (changes[key]) { revision++; apply(changes[key].newValue); }
  });
  api.storage.local.get(key).then(values => {
    if (!revision) apply(values[key]);
  }).catch(() => {
    if (revision) return;
    error.textContent = 'Couldn’t read the browser control setting.';
    error.hidden = false;
  });
  input.onchange = async () => {
    const value = input.checked;
    const current = ++revision;
    input.disabled = true;
    try {
      await api.storage.local.set({ [key]: value });
      if (current === revision) apply(value);
    } catch {
      if (current !== revision) return;
      input.checked = !value;
      input.disabled = false;
      error.hidden = false;
    }
  };
}

function mountAgentControls(api) {
  const enabled = 'breezerAgentControlEnabled';
  const grants = 'breezerAgentGrants';
  const control = 'breezerBrowserControlEnabled';
  const input = $('agent-enabled');
  const error = $('agent-error');
  const all = $('agent-revoke-all');
  const changes = localStorageChanges(api);
  let rows = [];
  let timer;
  let revision = 0;

  async function save(action) {
    error.hidden = true;
    try {
      await action();
    } catch {
      error.textContent = 'Couldn’t save external program permissions.';
      error.hidden = false;
    }
    refresh();
  }
  input.onchange = () => {
    input.disabled = true;
    save(() => api.storage.local.set({ [enabled]: input.checked }));
  };
  const revokeGrant = options => save(async () => {
    const result = await api.runtime.sendMessage({ type: 'agent.revoke', ...options });
    if (!result?.ok) throw Error('Revocation failed');
  });
  all.onclick = () => revokeGrant({ all: true });

  async function refresh() {
    const current = ++revision;
    let state;
    try {
      state = await api.storage.local.get([enabled, grants, control]);
    } catch {
      if (current !== revision) return;
      input.disabled = true;
      error.textContent = 'Couldn’t read external program permissions.';
      error.hidden = false;
      return;
    }
    if (current !== revision) return;
    input.disabled = state[control] === false;
    input.checked = state[enabled] === true;
    $('agent-gate').hidden = !input.disabled;
    clearInterval(timer);
    rows.forEach(row => row.remove());
    const entries = state[grants] || [];
    rows = entries.map(grant => {
      const row = el('div', 'setting-row');
      const label = el('div', 'setting-label');
      const info = el('small');
      label.append(el('span', '', { text: grant.program.name }), info);
      const revoke = el('button', 'button danger', { text: 'Revoke', 'aria-label': 'Revoke ' + grant.program.name });
      revoke.onclick = () => revokeGrant({ id: grant.id });
      row.append(label, revoke);
      return row;
    });
    $('agent-grants').parentNode.append(...rows);
    function updateTimes() {
      let active = 0;
      entries.forEach((grant, index) => {
        const seconds = Math.ceil((grant.expires - Date.now()) / 1000);
        const row = rows[index];
        row.hidden = Boolean(grant.expires && seconds <= 0);
        if (row.hidden) return;
        active++;
        const mode = grant.mode === 'always' ? 'Always' : grant.mode === 'once' ? 'Once' : '30 minutes';
        const left = grant.expires ? ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left` : '';
        row.querySelector('small').textContent = `${mode}${left} · Added ${new Date(grant.created).toLocaleDateString()}`;
      });
      all.hidden = !active;
      $('agent-empty').hidden = Boolean(active);
      if (!active) clearInterval(timer);
    }
    if (entries.some(grant => grant.expires)) timer = setInterval(updateTimes, 1000);
    updateTimes();
  }
  const changed = delta => {
    if (delta[enabled] || delta[grants] || delta[control]) refresh();
  };
  changes.addListener(changed);
  globalThis.addEventListener?.('pagehide', () => {
    revision++;
    clearInterval(timer);
    changes.removeListener(changed);
  }, { once: true });
  refresh();
}

export async function mountSettings({ api, workspace, callBridge, loadAppearance, applyAppearance, darkQuery }) {
  $('settings').hidden = false;
  document.title = 'Settings';
  const appearanceReady = loadAppearance();
  // Core settings must not wait for a native package repair or migration.
  const assistant = await assistantState(api) && await readyAssistant(api);
  const featuresReady = mountFeatures(api, appearanceReady, assistant);
  void mountUsageSettings({ api, container: $('usage-settings') });
  groupSection($('usage-settings'));
  const passwords = mountPasswords({ container: $('password-settings'), api });
  groupSection($('password-settings'));
  let nav = null;
  // The card's password steps live in the Passwords category; show it before revealing them.
  const passwordSteps = { showImport() { nav?.open('passwords'); passwords.showImport(); } };
  const onboarding = mountOnboarding({ container: $('settings-onboarding'), api, passwords: passwordSteps });
  addEventListener('pagehide', () => onboarding.dispose(), { once: true });
  if (!HAS_NATIVE_HELPER) {
    const assistantGroup = $('nav-group-ai');
    const newTab = document.querySelector('#settings-categories [data-category="newtab"]');
    newTab.querySelector('span').textContent = 'New tab';
    $('settings-categories').querySelector('[aria-label="Breezer"]').append(newTab.closest('li'));
    assistantGroup.nextElementSibling.remove();
    assistantGroup.remove();
    $('organato-heading').textContent = 'New tab';
    $('organato-settings').dataset.searchTerms = 'dashboard shortcuts';
    $('organato-settings').closest('[data-page]').setAttribute('aria-label', 'New tab');
    for (const element of document.querySelectorAll('[data-native-helper]')) element.remove();
    void mountDashboardPreference(api);
  } else if (typeof api.runtime?.connect === 'function') {
    if (HAS_APP_UPDATER) mountUpdates(api);
    else $('update-settings').remove();
    mountOrganato(api);
  }
  if (!assistant && HAS_NATIVE_HELPER) {
    const installer = $('assistant-install');
    for (const section of installer.parentElement.children) section.hidden = section !== installer;
    $('nav-group-ai').textContent = 'Optional features';
    $('organato-ai').closest('.setting-row').hidden = true;
    $('automation-enabled').previousElementSibling.querySelector('small').textContent = 'Allow tab workflows in this profile.';
    if (!api.extension?.inIncognitoContext) mountInstaller(api, installer, () => location.reload());
    else installer.hidden = true;
  }
  if (assistant && typeof api.runtime?.connect === 'function') {
    if (PLATFORM === 'mac') mountRecallOS(api, assistant);
    const contextSettings = mountContextSettings({ container: $('context-settings'), api });
    groupSection($('context-settings'));
    window.addEventListener('pagehide', () => contextSettings.dispose(), { once: true });
  }
  if (assistant && typeof api.runtime?.sendNativeMessage === 'function') mountModelSettings(api, assistant);
  if (assistant) void mountSearchSettings(api, document);
  mountAutomation(api);
  if (assistant && PLATFORM === 'mac') mountAgentControls(api);
  else {
    $('agent-enabled').closest('.setting-row').remove();
    $('agent-error').remove();
    $('agent-grants').remove();
  }
  const tabCost = $('tab-cost');
  mountTabCost({ api, root: tabCost });
  if (!tabCost.childElementCount) tabCost.closest('section').remove();
  nav = mountSettingsNav({ api });
  mountBrowserControls({ api, callBridge, container: $('browser-controls'), privacy: $('browser-privacy-controls'), onChange: nav.refreshAvailability });
  void featuresReady.then(() => nav.refreshAvailability());
  let [{ appearance, available, error }, store, experiments] = await Promise.all([appearanceReady, workspace.readStore(), readExperiments(api)]);

  // ------------------------------------------------------------ appearance

  const swatches = $('theme-swatches');
  for (const [id, look] of Object.entries(THEME_LOOKS)) {
    const swatch = el('button', 'swatch swatch-look', { role: 'radio', type: 'button', 'aria-describedby': `look-${id}-about` });
    swatch.dataset.value = `look:${id}`;
    const preview = el('span', 'preview look-preview', { 'aria-hidden': 'true' });
    preview.dataset.look = id;
    const side = el('span', 'p-side');
    side.append(el('span', 'p-row'), el('span', 'p-row active'), el('span', 'p-row'));
    const compose = el('span', 'p-compose');
    compose.append(el('i'));
    preview.append(side, compose);
    const name = el('span', 'swatch-name', { text: look.name });
    const about = el('small', 'swatch-about', { id: `look-${id}-about`, text: look.description });
    swatch.append(preview, name, about);
    swatches.append(swatch);
  }
  const lookStatus = el('div', 'look-status', { role: 'status', 'aria-live': 'polite' });
  const lookStatusText = el('span');
  const lookCancel = el('button', 'button look-cancel', { type: 'button', text: 'Cancel' });
  lookStatus.append(lookStatusText, lookCancel);
  lookStatus.hidden = true;
  if (typeof swatches.after === 'function') swatches.after(lookStatus); else swatches.parentNode?.append(lookStatus);
  let lookState = { look: null, canCancel: false };
  const cancelLook = Symbol('cancel-look');

  const groups = [...document.querySelectorAll('.segmented[data-field]')];
  const width = $('sidebar-width');
  const switches = [...document.querySelectorAll('.switch[data-field]')];
  const ranges = [...document.querySelectorAll('input[type="range"][data-field]')];
  const appearanceControls = [...groups.flatMap((group) => [...group.querySelectorAll('[role="radio"]')]), ...swatches.children, $('custom-theme-color'), $('custom-theme-apply'), ...ranges, ...switches];
  const rowOf = (selector) => document.querySelector(selector).closest('.setting-row');
  // The sidebar address takes the top bar's place, but only beside sidebar tabs.
  const topBarReplaced = () => experiments.sidebarSearch && appearance.layout !== 'top';
  // Rows whose setting is kept but has no visible effect with the current layout or frame.
  const mutedRows = [
    [rowOf('[data-field="sidebarMode"]'), () => appearance.layout === 'top'],
    [width.closest('.setting-row'), () => appearance.layout === 'top'],
    [rowOf('[data-field="sidebarFontSize"]'), () => appearance.layout === 'top'],
    [rowOf('[data-pref="folderColors"]'), () => appearance.layout === 'top'],
    [rowOf('[data-field="alwaysShowSidebar"]'), () => !appearance.frameless],
    [rowOf('[data-field="alwaysShowTopBar"]'), () => !appearance.frameless || topBarReplaced()],
  ];

  // Writes go to the browser one at a time. The newest request per field waits
  // its turn, so controls stay enabled and keep focus while a write is pending.
  const queued = new Map();
  let writing = null;
  const drafts = new Set();
  const settled = (field) => (writing?.field === field ? writing.value : appearance[field]);
  const wanted = (field) => (queued.has(field) ? queued.get(field) : settled(field));
  const saving = (field) => queued.has(field) || writing?.field === field;

  function renderAppearance() {
    applyAppearance(appearance);
    const preview = $('layout-preview');
    preview.dataset.tabs = appearance.layout;
    preview.dataset.sidebar = !appearance.alwaysShowSidebar && appearance.frameless
      ? 'autoHide' : appearance.sidebarMode;
    preview.dataset.topBar = topBarReplaced() ? 'none' : !appearance.frameless || appearance.alwaysShowTopBar ? 'visible' : 'autoHide';
    preview.dataset.address = appearance.centeredAddressBar ? 'center' : 'left';
    preview.dataset.url = appearance.minimalUrl ? 'minimal' : 'full';
    const sidebarNames = { expanded: 'Expanded sidebar', compact: 'Compact sidebar', autoHide: 'Sidebar on hover' };
    const tabs = appearance.layout === 'top' ? 'Tabs across the top'
      : appearance.frameless && preview.dataset.sidebar === 'autoHide' && appearance.sidebarMode !== 'autoHide'
        ? `${sidebarNames[appearance.sidebarMode]} on hover in frameless mode` : sidebarNames[preview.dataset.sidebar];
    $('layout-preview-summary').textContent = `${tabs}. ${{ none: 'Address in the sidebar.', autoHide: 'Top bar on hover.', visible: 'Top bar visible.' }[preview.dataset.topBar]}`;
    for (const group of groups) setRadioValue(group, appearance[group.dataset.field]);
    // A look counts only while the browser still shows its seed.
    const look = lookState.look && THEME_LOOKS[lookState.look]?.seed === String(appearance.theme).toLowerCase() ? lookState.look : null;
    setRadioValue(swatches, `look:${look}`);
    swatches.setAttribute('aria-busy', String(saving('theme')));
    lookStatus.hidden = !look;
    if (look) lookStatusText.textContent = `${THEME_LOOKS[look].name} is on.${lookState.canCancel ? ' Your previous theme is saved.' : ''}`;
    lookCancel.hidden = !lookState.canCancel;
    lookCancel.disabled = saving('theme') || !available;
    lookCancel.setAttribute('aria-label', look ? `Cancel ${THEME_LOOKS[look].name} and return to your previous theme` : 'Cancel');
    const customSelected = !look && /^#[0-9a-fA-F]{6}$/.test(appearance.theme);
    $('custom-theme-note').textContent = look ? `Replaces ${THEME_LOOKS[look].name} with one color.` : customSelected ? 'Custom color overrides the sidebar’s space color while selected.' : 'Use one color across the browser and sidebar.';
    $('custom-theme-apply').setAttribute('aria-pressed', String(customSelected));
    if (/^#[0-9a-fA-F]{6}$/.test(appearance.theme) && document.activeElement !== $('custom-theme-color')) $('custom-theme-color').value = appearance.theme;
    for (const range of ranges) {
      const field = range.dataset.field;
      if (!drafts.has(field) && !saving(field)) range.value = String(appearance[field]);
      $(`${range.id}-value`).textContent = `${range.value} px`;
    }
    for (const control of switches) control.setAttribute('aria-checked', String(appearance[control.dataset.field]));
    for (const [row, muted] of mutedRows) row.classList.toggle('muted-row', muted());
    for (const control of appearanceControls) {
      const disabled = !available;
      if (control.tagName === 'INPUT') control.disabled = disabled;
      else control.setAttribute('aria-disabled', String(disabled));
    }
    const note = $('bridge-note');
    if (!available) {
      note.textContent = error
        ? `Couldn’t read browser appearance settings: ${error} Reopen this page to try again.`
        : 'Browser appearance settings need Breezer’s browser integration, which this build doesn’t include. Defaults are shown and can’t be changed here.';
      note.hidden = false;
    } else {
      note.hidden = true;
    }
  }

  function request(field, value) {
    if (!available) return;
    queued.delete(field);
    if (field === 'theme' || value !== settled(field)) queued.set(field, value);
    if (field === 'theme') {
      swatches.setAttribute('aria-busy', 'true');
      lookCancel.disabled = true;
    }
    void drain();
  }

  async function drain() {
    if (writing) return;
    while (queued.size) {
      const [field, value] = queued.entries().next().value;
      queued.delete(field);
      if (field !== 'theme' && value === appearance[field]) continue;
      writing = { field, value };
      await write(field, value);
      writing = null;
    }
    renderAppearance();
  }

  // Applies one field through the bridge. The UI only shows the value the browser reports back.
  async function write(field, value) {
    const errorId = FIELD_ERRORS[field];
    const look = field === 'theme' && typeof value === 'string' && value.startsWith('look:') ? value.slice(5) : null;
    showError(errorId, '');
    try {
      if (field === 'theme') {
        if (value === cancelLook || look) {
          const result = await (look ? applyThemeLook(look, { api }) : cancelThemeLook({ api }));
          if (result.appearance) appearance = result.appearance;
        } else {
          appearance = await applyThemeColor(value, { api });
        }
        await refreshLook();
      } else {
        const patch = validateAppearancePatch({ [field]: value });
        let result = await callBridge('setAppearance', patch);
        if (!result || typeof result !== 'object') result = await callBridge('getAppearance');
        appearance = normalizeAppearance(result);
        await api.storage.local.set({ [APPEARANCE_REV_KEY]: Date.now() }).catch(() => {});
      }
      if (value !== cancelLook && appearance[field] !== (look ? THEME_LOOKS[look].seed : value)) {
        showError(errorId, `The browser kept ${FIELD_LABELS[field]} at ${VALUE_LABELS[appearance[field]] ?? appearance[field]}.`);
      }
    } catch (failure) {
      const message = value === cancelLook ? 'Couldn’t return to your previous theme.' : `Couldn’t change the ${FIELD_LABELS[field]}.`;
      showError(errorId, `${message} ${errorText(failure)}`);
    } finally {
      renderAppearance();
    }
  }

  for (const group of groups) wireRadioGroup(group, (value) => request(group.dataset.field, value));
  const refreshLook = async () => {
    try { lookState = await readThemeLook({ api, theme: available ? appearance.theme : null }); } catch { /* keeps the last state */ }
    renderAppearance();
  };
  wireRadioGroup(swatches, (value) => request('theme', value));
  lookCancel.addEventListener('click', () => request('theme', cancelLook));
  localStorageChanges(api)?.addListener((changes) => {
    if (changes?.[ARTWORK_KEY] || changes?.[LOOK_UNDO_KEY]) void refreshLook();
  });
  $('custom-theme-apply').addEventListener('click', () => request('theme', $('custom-theme-color').value));
  for (const control of switches) {
    control.addEventListener('click', () => {
      if (control.getAttribute('aria-disabled') !== 'true') request(control.dataset.field, !wanted(control.dataset.field));
    });
  }
  for (const range of ranges) {
    range.addEventListener('input', () => {
      drafts.add(range.dataset.field);
      $(`${range.id}-value`).textContent = `${range.value} px`;
    });
    range.addEventListener('change', () => {
      drafts.delete(range.dataset.field);
      request(range.dataset.field, Number(range.value));
      renderAppearance();
    });
  }

  const refreshAppearance = async () => {
    if (writing || queued.size) return;
    ({ appearance, available, error } = await loadAppearance());
    await refreshLook();
  };
  darkQuery.addEventListener('change', () => applyAppearance(appearance));
  addEventListener('focus', () => void refreshAppearance());
  api.runtime?.onMessage?.addListener(message => {
    if (message?.type === 'breezer.theme.refresh') void refreshAppearance();
  });

  // ------------------------------------------------------------ spaces

  // Set when the store changed while a name was being edited; rendered once editing ends.
  let spacesStale = false;

  async function mutateSpaces(fn) {
    showError('spaces-error', '');
    try {
      await workspace.update(fn);
    } catch (failure) {
      showError('spaces-error', errorText(failure));
    }
    // Re-read either way so a rejected edit shows the saved value again.
    try {
      store = await workspace.readStore();
      renderSpaces();
    } catch {}
  }

  function renderSpaces() {
    spacesStale = false;
    const list = $('space-list');
    const focused = document.activeElement?.closest?.('[data-space]');
    const restore = focused ? { id: focused.dataset.space, control: document.activeElement.dataset.control } : null;
    list.replaceChildren(...store.spaces.map(spaceItem));
    if (restore) {
      const target = list.querySelector(`[data-space="${CSS.escape(restore.id)}"] [data-control="${restore.control}"]`);
      (target && !target.disabled ? target : list.querySelector(`[data-space="${CSS.escape(restore.id)}"] input`))?.focus();
    }
    $('settings-add-space').hidden = store.spaces.length >= MAX_SPACES;
    for (const group of document.querySelectorAll('.segmented[data-pref]')) setRadioValue(group, tabPreference(store.prefs, group.dataset.pref));
  }

  function spaceItem(space, index) {
    // data-control lets a re-render put focus back on the same control.
    const control = (tag, className, name, attrs) => {
      const node = el(tag, className, attrs);
      node.dataset.control = name;
      return node;
    };
    const item = el('li', 'space-item');
    item.dataset.space = space.id;
    item.dataset.tone = space.tone;

    const name = control('input', 'space-name-input', 'name', { id: `space-name-${space.id}`, type: 'text', maxlength: '60', 'aria-label': `Name of space ${index + 1}` });
    name.value = space.name;
    name.addEventListener('change', () => void mutateSpaces((draft) => renameSpace(draft, space.id, name.value)));
    name.addEventListener('keydown', (event) => { if (event.key === 'Enter') name.blur(); });

    const tone = control('select', '', 'tone');
    for (const value of TONES) {
      const option = el('option', '', { value, text: TONE_NAMES[value] });
      option.selected = value === space.tone;
      tone.append(option);
    }
    tone.addEventListener('change', () => void mutateSpaces((draft) => setSpaceTone(draft, space.id, tone.value)));
    const toneLabel = el('label', 'tone-select');
    toneLabel.append(el('span', 'sr-only', { text: `Color for ${space.name}` }), tone);

    const move = (direction, step, text, disabled) => {
      const label = `Move ${space.name} ${direction}`;
      const button = control('button', 'small-button', direction, { type: 'button', 'aria-label': label, title: label, text });
      button.disabled = disabled;
      button.addEventListener('click', () => void mutateSpaces((draft) => moveSpace(draft, space.id, step)));
      return button;
    };

    // Delete asks for a second click, and leaving the button cancels the request.
    const remove = control('button', 'small-button danger', 'delete', { type: 'button' });
    const confirming = (armed) => {
      remove.dataset.confirm = String(armed);
      remove.textContent = armed ? 'Confirm delete' : 'Delete';
      remove.setAttribute('aria-label', armed ? `Confirm deleting ${space.name}. Its tabs move to the first space.` : `Delete ${space.name}`);
    };
    confirming(false);
    remove.disabled = store.spaces.length <= 1;
    remove.addEventListener('click', () => {
      if (remove.dataset.confirm === 'true') void mutateSpaces((draft) => removeSpace(draft, space.id));
      else confirming(true);
    });
    remove.addEventListener('blur', () => confirming(false));

    const actions = el('div', 'space-actions');
    actions.append(move('up', -1, '↑', index === 0), move('down', 1, '↓', index === store.spaces.length - 1), remove);
    item.append(el('span', 'space-swatch', { 'aria-hidden': 'true' }), name, toneLabel, actions);
    return item;
  }

  $('space-list').addEventListener('focusout', () => {
    setTimeout(() => {
      if (spacesStale && !document.activeElement?.matches?.('.space-name-input')) renderSpaces();
    });
  });

  $('settings-add-space').addEventListener('click', () => {
    const used = new Set(store.spaces.map((space) => space.tone));
    const tone = TONES.find((value) => !used.has(value)) || appearance.theme;
    void mutateSpaces((draft) => addSpace(draft, { tone })).then(() => {
      const inputs = $('space-list').querySelectorAll('input');
      inputs[inputs.length - 1]?.focus();
      inputs[inputs.length - 1]?.select();
    });
  });

  // ------------------------------------------------------------ tab behavior

  for (const group of document.querySelectorAll('.segmented[data-pref]')) {
    const errorId = group.dataset.error || 'tabs-error';
    wireRadioGroup(group, async (value) => {
      showError(errorId, '');
      try {
        await workspace.update((draft) => setPrefs(draft, { [group.dataset.pref]: value }));
        store = await workspace.readStore();
        setRadioValue(group, tabPreference(store.prefs, group.dataset.pref));
      } catch (failure) {
        showError(errorId, `Couldn’t save that change. ${errorText(failure)}`);
      }
    });
  }

  // ------------------------------------------------------------ browser settings links

  for (const button of document.querySelectorAll('.link-list [data-url]')) {
    button.addEventListener('click', async () => {
      try {
        const [current] = await api.tabs.query({ active: true, currentWindow: true });
        await api.tabs.create({ url: button.dataset.url, ...(current ? { index: current.index + 1, windowId: current.windowId } : {}) });
      } catch (failure) {
        button.closest('li').dataset.error = 'true';
        button.title = `Couldn’t open ${button.dataset.url}. ${errorText(failure)}`;
      }
    });
  }

  localStorageChanges(api).addListener((changes) => {
    if (changes[STORE_KEY]) {
      store = normalizeStore(changes[STORE_KEY].newValue);
      const editing = document.activeElement?.matches?.('.space-name-input');
      if (editing) spacesStale = true;
      else renderSpaces();
    }
    if (changes[APPEARANCE_REV_KEY]) void refreshAppearance();
  });

  watchExperiments(api, next => { experiments = next; renderAppearance(); });
  renderAppearance();
  void refreshLook();
  renderSpaces();
}

async function mountDashboardPreference(api) {
  const input = $('dashboard-enabled');
  const loaded = await mountStoredToggle(input, {
    api, key: DASHBOARD_ENABLED_KEY,
    report: (message) => showError('dashboard-error', message),
    loadError: 'Could not load your dashboard setting. Reload Settings to try again.',
    saveError: 'Could not save your dashboard setting. Try again.',
  });
  if (!loaded) return;
  const onChanged = (changes) => {
    if (changes[DASHBOARD_ENABLED_KEY]) input.checked = changes[DASHBOARD_ENABLED_KEY].newValue !== false;
  };
  const events = localStorageChanges(api);
  events?.addListener(onChanged);
  window.addEventListener('pagehide', () => events?.removeListener(onChanged), { once: true });
}

function mountRecallOS(api, assistant) {
  const details = $('recallos-settings');
  const form = $('recallos-form');
  const status = $('recallos-connection-status');
  const disconnect = $('recallos-disconnect');
  details.hidden = false;
  let busy = false;
  async function request(action) {
    if (busy) return;
    busy = true;
    const fields = action === 'connect' ? {
      origin: $('recallos-origin').value.trim(), domain: $('recallos-domain').value.trim(),
      token: $('recallos-token').value.trim(),
    } : {};
    $('recallos-token').value = '';
    for (const control of form.elements) control.disabled = true;
    status.textContent = action === 'connect' ? 'Checking client access…' : 'Checking connection…';
    try {
      const result = await api.runtime.sendNativeMessage(NATIVE_HOST, { type: 'recallos-settings', action, ...fields, assistant: assistant.payload });
      if (result?.type !== 'recallos-settings-result') throw new Error('The native helper does not support RecallOS settings.');
      if (!result.ok) throw new Error(result.error || 'Could not read the connection.');
      const saved = result.connection;
      disconnect.hidden = !saved;
      $('recallos-origin').value = saved?.origin || '';
      $('recallos-domain').value = saved?.domain || '';
      status.textContent = saved ? `Connected to ${saved.domain} at ${saved.origin}.` : 'Disconnected';
    } catch (error) { status.textContent = error.message; }
    finally {
      busy = false;
      for (const control of form.elements) control.disabled = false;
    }
  }
  details.addEventListener('toggle', () => { if (details.open) void request('status'); });
  form.addEventListener('submit', event => { event.preventDefault(); void request('connect'); });
  disconnect.addEventListener('click', () => { void request('disconnect'); });
}

const ORGANATO_FAILURES = {
  timeout: 'Organato connection timed out. Check your connection and try again.',
  disconnected: 'Connection closed. Try again.',
  unreachable: 'Breezer could not connect to Organato. Try again.',
};

export function mountOrganato(api, { timeoutMs = 85000, retryMs = 5000 } = {}) {
  const mappings = { 'dashboard-enabled': 'dashboardEnabled', 'organato-enabled': 'enabled', 'organato-ai': 'allowAI' };
  const controls = ['organato-connect', 'organato-disconnect', 'organato-key', ...Object.keys(mappings)];
  const status = $('organato-status');
  const channel = createPortChannel(api, 'breezer-organato-settings');
  let pending = null, retry, connected = false;
  // The values Organato last reported; a failed or timed-out change goes back to them.
  let confirmed = null;
  const show = values => { for (const [id, field] of Object.entries(mappings)) $(id).checked = values[field]; };
  // The switches stay off until Organato first reports, so a change never
  // supersedes that read or falls back to the page's placeholder values.
  const busy = value => {
    for (const id of controls) $(id).disabled = value || (id in mappings && !confirmed);
    $('organato-disconnect').disabled = value || !connected;
    $('organato-disconnect').hidden = !connected;
  };
  const finish = (text, error = false) => {
    pending = null; busy(false);
    if (error && confirmed) show(confirmed);
    // Until a first read succeeds the switches stay off; keep asking.
    if (error && !confirmed && !channel.closed) { clearTimeout(retry); retry = setTimeout(() => request('view'), retryMs); retry?.unref?.(); }
    status.dataset.state = error ? 'error' : '';
    if (text) status.textContent = text;
  };
  const replied = message => {
    if (!message.ok) { finish(message.error, true); return; }
    connected = message.value.connected === true;
    confirmed = message.value;
    clearTimeout(retry);
    show(confirmed);
    finish(message.value.connected ? 'Organato connected.' : 'Connect Organato to show deadlines on your new tab.');
  };
  const progressed = message => { status.textContent = typeof message.stage === 'string' ? message.stage : 'Connecting to Organato…'; };
  const failed = reason => { if (reason !== 'closed') finish(ORGANATO_FAILURES[reason], true); };
  // A new request replaces a pending read, whose late reply is then ignored. A pending change is never replaced.
  const request = (type, settings) => {
    if (channel.closed || pending?.type === 'configure') return;
    if (pending) channel.cancel(pending.id);
    status.dataset.state = '';
    busy(type === 'configure');
    const id = channel.request({ type, settings }, { timeoutMs, onReply: replied, onProgress: progressed, onFail: failed });
    pending = id && { id, type };
  };
  for (const [id, field] of Object.entries(mappings)) $(id).addEventListener('change', () => request('configure', { [field]: $(id).checked }));
  $('organato-connect').addEventListener('click', () => {
    const key = $('organato-key').value.trim(); $('organato-key').value = '';
    status.textContent = 'Connecting to Organato…'; request('configure', { key });
  });
  $('organato-disconnect').addEventListener('click', () => request('configure', { disconnect: true }));
  const dispose = () => { channel.dispose(); clearTimeout(retry); };
  window.addEventListener('pagehide', dispose, { once: true });
  request('view');
  return { dispose };
}
