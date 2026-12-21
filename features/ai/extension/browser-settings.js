import { el } from './settings-controls.js';

// These controls use the same profile preferences as chrome://settings.
const startup = [[5, 'Open New Tab'], [1, 'Resume the last session'], [4, 'Open specific pages']];
const STARTUP_PAGES = 'session.startup_urls';
const STARTUP_WITHOUT_PAGES = 'Open New Tab until you add startup pages';
const searchEngine = { id: 'browser-search-engine', title: 'Default search engine', note: 'Used by the address bar and New Tab.', terms: 'google bing duckduckgo brave omnibox' };
const onStartup = { id: 'browser-startup', key: 'session.restore_on_startup', title: 'On startup', note: 'Choose what opens when you launch Breezer.', options: startup };
const zoom = { id: 'browser-page-zoom', title: 'Default page zoom', note: 'Sites with their own zoom level keep it.', options: [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500].map(percent => [percent, percent + '%']) };
const pref = (key, title, note, options) => ({ id: key.replaceAll('.', '-'), key, title, note, options });

const groups = [
  ['Search and startup', [
    searchEngine,
    onStartup,
    pref('search.suggest_enabled', 'Search suggestions', 'Send what you type to your search engine for suggestions.'),
  ]],
  ['Pages and toolbar', [
    zoom,
    pref('webkit.webprefs.default_font_size', 'Default proportional font size', 'Used when a site follows the browser’s text defaults.', [[9, 'Very small'], [12, 'Small'], [16, 'Medium'], [20, 'Large'], [24, 'Very large']]),
    pref('browser.show_home_button', 'Show Home button', 'Add a Home button to the toolbar.'),
    pref('helium.browser.new_tab_next_to_active', 'Open top tabs beside the current tab', 'Keep related tabs together in the top tab bar.'),
    pref('helium.browser.shift_right_click_context_menu', 'Use Shift + right-click for the browser menu', 'Open Breezer’s context menu on sites that provide their own.'),
  ]],
  ['Language and accessibility', [
    pref('browser.enable_spellchecking', 'Spell check', 'Check spelling as you type on web pages.'),
    pref('settings.a11y.focus_highlight', 'Highlight keyboard focus', 'Show a visible outline around the focused item.'),
  ]],
  ['Privacy and autofill', [
    pref('helium.global_privacy_control', 'Global Privacy Control', 'Ask sites to respect your privacy choices.'),
    pref('enable_do_not_track', 'Send Do Not Track', 'Send a Do Not Track request with browsing traffic.'),
    pref('autofill.profile_enabled', 'Save and fill addresses', 'Use saved addresses in forms.'),
    pref('autofill.credit_card_enabled', 'Save and fill payment methods', 'Use saved payment methods at checkout.'),
  ]],
  ['Downloads and performance', [
    pref('download.prompt_for_download', 'Ask where to save downloads', 'Choose a location each time you download a file.'),
    pref('performance_tuning.high_efficiency_mode.state', 'Memory Saver', 'Free memory from inactive tabs.', [[0, 'Off'], [2, 'On']]),
    pref('performance_tuning.high_efficiency_mode.aggressiveness', 'Memory Saver level', 'Choose how soon inactive tabs can release memory.', [[0, 'Moderate'], [1, 'Balanced'], [2, 'Maximum']]),
  ]],
];

function settingsCall(api, method, ...args) {
  return new Promise((resolve, reject) => {
    api.settingsPrivate[method](...args, result => {
      const failure = api.runtime?.lastError;
      if (failure) reject(new Error(failure.message));
      else resolve(result);
    });
  });
}

function createControl(spec) {
  const row = el('div', 'setting-row browser-pref');
  row.hidden = true;
  if (spec.terms) row.dataset.searchTerms = spec.terms;
  const status = el('small', '', { id: `${spec.id}-status`, role: 'status' });
  status.hidden = true;
  const label = el('label', 'setting-label', { for: spec.id, text: spec.title });
  label.append(el('small', '', { text: spec.note }), status);
  const control = spec.options || spec === searchEngine
    ? el('select', '', { id: spec.id, 'aria-describedby': status.id })
    : el('input', 'toggle', { id: spec.id, type: 'checkbox', 'aria-describedby': status.id });
  control.disabled = true;
  row.append(label, control);
  return { row, control, status };
}

function setOptions(control, entries, value) {
  const options = entries.map(([key, title]) => new Option(title, key));
  if (!options.some(option => option.value === String(value))) {
    const current = new Option(value == null ? 'No default selected' : 'Current setting', value ?? '');
    current.disabled = true;
    options.unshift(current);
  }
  control.replaceChildren(...options);
  control.value = String(value ?? '');
}

const isManaged = pref => pref.userControlDisabled || ['ENFORCED', 'PARENT_SUPERVISED'].includes(pref.enforcement);

export function mountBrowserControls({ container, privacy, api, callBridge, setup = false, onChange = () => {} }) {
  const doc = container.ownerDocument;
  const reads = [];
  const prefReads = new Map();
  const writes = new Set();
  const bind = (group, section, spec, read, write, paint) => {
    const { row, control, status } = createControl(spec);
    if (spec.before) spec.before.before(row);
    else group.append(row);
    let revision = 0;
    let saving = false;
    let current;
    const report = text => { status.hidden = !text; status.textContent = text; };
    const update = data => {
      current = data;
      paint(control, data);
      row.hidden = false;
      section.hidden = false;
      control.disabled = saving || Boolean(data.managed);
      report(data.managed ? 'Controlled by browser policy or an extension.' : data.note || '');
    };
    const refresh = async () => {
      if (saving || (doc.visibilityState === 'hidden' && current)) return;
      const at = ++revision;
      try {
        const data = await read();
        if (at === revision) update(data);
      } catch {
        if (at !== revision) return;
        control.disabled = true;
        if (current) report('Couldn’t read the current value. Reopen Settings to try again.');
      } finally {
        if (at === revision) onChange();
      }
    };
    reads.push(refresh);
    const save = async () => {
      if (!current || saving || control.disabled) return;
      ++revision;
      saving = true;
      control.disabled = true;
      try {
        const result = await write(control.type === 'checkbox' ? control.checked : control.value);
        if (result === false) throw new Error('The browser rejected the change.');
        update(await read());
      } catch {
        try { update(await read()); } catch { paint(control, current); }
        report('Couldn’t save this setting.');
      } finally {
        saving = false;
        control.disabled = Boolean(current.managed);
        onChange();
      }
    };
    control.addEventListener('change', () => {
      const pending = save();
      writes.add(pending);
      void pending.finally(() => writes.delete(pending));
    });
    return { control, refresh };
  };

  // Keep the browser's per-profile preference as the only source of truth.
  const sideKey = 'helium.browser.vertical_right_aligned';
  const mode = !setup && doc.getElementById('sidebar-mode-label')?.closest('.setting-row');
  if (mode && api.settingsPrivate?.getPref && api.settingsPrivate?.setPref) {
    const spec = pref(sideKey, 'Sidebar position', 'Choose which side of the window shows your tabs.',
      [['left', 'Left'], ['right', 'Right']]);
    spec.before = mode;
    spec.terms = 'left right vertical tabs';
    const preview = doc.getElementById('layout-preview');
    const binding = bind(mode.parentElement, mode.closest('.settings-section'), spec, async () => {
      const data = await settingsCall(api, 'getPref', sideKey);
      if (data?.type?.toLowerCase() !== 'boolean' || typeof data.value !== 'boolean') {
        throw new Error('Sidebar position is unavailable.');
      }
      return { value: data.value ? 'right' : 'left', managed: isManaged(data) };
    }, side => settingsCall(api, 'setPref', sideKey, side === 'right', ''), (control, { value }) => {
      setOptions(control, spec.options, value);
      preview.dataset.side = value;
    });
    prefReads.set(sideKey, binding.refresh);
  }

  const sections = setup ? [['', [searchEngine, onStartup]]] : groups;
  let engineControl;
  let startupControl;
  let startupPagesMissing = false;
  for (const [title, specs] of sections) {
    const section = el('section', setup ? '' : 'settings-section browser-controls-section');
    section.hidden = true;
    if (!setup) section.append(el('h2', '', { text: title }));
    const group = el('div', 'setting-group browser-controls-group');
    section.append(group);
    for (const spec of specs) {
      if (spec === searchEngine && api.breezerPrivate?.getSearchEngines && api.breezerPrivate?.setSearchEngine) {
        engineControl = bind(group, section, spec, async () => {
          const result = await callBridge('getSearchEngines');
          if (!Array.isArray(result?.engines)) throw new Error('Search engines are unavailable.');
          return result;
        }, id => callBridge('setSearchEngine', id), (control, { selected, engines }) => {
          const names = new Map();
          for (const engine of engines) names.set(engine.name, (names.get(engine.name) || 0) + 1);
          setOptions(control, engines.map(({ id, name, keyword }) => [id, names.get(name) > 1 && keyword ? `${name} (${keyword})` : name]), selected);
        }).control;
      } else if (spec === zoom && api.settingsPrivate?.getDefaultZoom) {
        let initialized = false;
        bind(group, section, spec,
          async () => ({ value: Math.round(await settingsCall(api, 'getDefaultZoom') * 100) }),
          value => settingsCall(api, 'setDefaultZoom', value === '33' ? 1 / 3 : value === '67' ? 2 / 3 : Number(value) / 100),
          (control, { value }) => {
            if (!initialized || control.value !== String(value)) setOptions(control, spec.options, value);
            initialized = true;
          });
      } else if (spec.key && api.settingsPrivate?.getPref && api.settingsPrivate?.setPref) {
        const binding = bind(group, section, spec, async () => {
          const value = await settingsCall(api, 'getPref', spec.key);
          if (value?.type?.toLowerCase() !== (spec.options ? 'number' : 'boolean')) throw new Error('Preference is unavailable.');
          let pagesMissing = false;
          if (setup && spec === onStartup && value.value === 4) {
            const pages = await settingsCall(api, 'getPref', STARTUP_PAGES).catch(() => null);
            pagesMissing = Array.isArray(pages?.value) && pages.value.length === 0;
          }
          return { ...value, managed: isManaged(value), pagesMissing,
            note: pagesMissing ? 'Use Manage startup pages to add a page. Until then, Breezer opens New Tab.' : '' };
        }, value => settingsCall(api, 'setPref', spec.key, spec.options ? Number(value) : value, ''), (control, { value, pagesMissing }) => {
          if (spec === onStartup) startupPagesMissing = pagesMissing;
          if (spec.options) setOptions(control, spec.options, value);
          else control.checked = value;
        });
        prefReads.set(spec.key, binding.refresh);
        if (spec === onStartup) {
          startupControl = binding.control;
          if (setup) prefReads.set(STARTUP_PAGES, binding.refresh);
        }
      }
    }
    if (group.children.length) (title === 'Privacy and autofill' && privacy ? privacy : container).append(section);
  }

  const refresh = () => Promise.all(reads.map(read => read()));
  const onVisibility = () => { if (doc.visibilityState === 'visible') void refresh(); };
  const onPrefs = changes => {
    for (const change of changes) void prefReads.get(change.key)?.();
  };
  api.settingsPrivate?.onPrefsChanged?.addListener(onPrefs);
  if (reads.length) {
    doc.defaultView?.addEventListener('focus', refresh);
    doc.addEventListener('visibilitychange', onVisibility);
  }
  doc.defaultView?.addEventListener('pagehide', () => {
    doc.defaultView.removeEventListener('focus', refresh);
    doc.removeEventListener('visibilitychange', onVisibility);
    api.settingsPrivate?.onPrefsChanged?.removeListener(onPrefs);
  }, { once: true });
  return {
    ready: refresh(),
    flush: () => Promise.all(writes),
    summary: () => {
      const rows = [];
      if (engineControl?.value) rows.push(['Search', engineControl.selectedOptions[0].textContent]);
      if (startupControl?.value) rows.push(['On startup', startupPagesMissing ? STARTUP_WITHOUT_PAGES : startupControl.selectedOptions[0].textContent]);
      return rows;
    },
  };
}
