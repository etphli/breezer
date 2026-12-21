// The setup guide. Every step is built once and kept in the DOM, so going back
// and forward never loses a choice, a typed name or a scroll position. Steps
// that don't apply (Side for tabs across the top, Name without Breezer AI)
// leave the progress rail instead of being skipped silently.

import { store, visibleSteps, STEP_IDS, startAiInstall, cancelAiInstall, uninstallAi } from './store.js';
import { LOOKS, LOOK_ORDER, MODE_NAMES, IMPORT_SOURCES } from './data.js';
import { createWindow } from './browser.js';
import { icon, esc } from './icons.js';

export const LABELS = { look: 'Look', tabs: 'Tabs', side: 'Side', import: 'Import', ai: 'Breezer AI', name: 'Name', ready: 'Ready' };
const ALL_STEPS = STEP_IDS;
export const stepsFor = visibleSteps;

const lookThumb = (id) => `<span class="look-thumb" data-look-thumb="${id}" aria-hidden="true"><i></i></span>`;

function template() {
  const looks = LOOK_ORDER.map(id => `<button type="button" role="radio" class="look" data-value="${id}" aria-checked="false" tabindex="-1">
      ${lookThumb(id)}<span class="look-name">${esc(LOOKS[id].name)}</span>
      <span class="look-check">${icon('check', { size: 12 })}</span></button>`).join('');
  const sources = IMPORT_SOURCES.map(src => `<button type="button" role="radio" class="source" data-value="${src.id}" aria-checked="false" tabindex="-1">
      <span class="source-mark" data-source="${src.id}" aria-hidden="true"></span>
      <span class="source-text"><strong>${esc(src.name)}</strong><small>${esc(src.detail)}</small></span>
      <span class="radio-dot" aria-hidden="true"></span></button>`).join('');
  const rail = ALL_STEPS.map(id => `<li data-step="${id}"><button type="button" class="rail-btn" data-go="${id}"><span class="rail-dot" aria-hidden="true"></span><span class="rail-label">${LABELS[id]}</span></button></li>`).join('');
  return `
  <div class="setup">
    <header class="setup-top">
      <div class="brand"><img src="art/icon.png" width="28" height="28" alt=""><span>Breezer setup</span></div>
      <button type="button" class="btn subtle" data-act="skip">Skip setup</button>
    </header>

    <main class="setup-stage">
      <div class="setup-copy">

        <section class="step" data-step="look" aria-labelledby="h-look">
          <h1 id="h-look" tabindex="-1">Welcome to Breezer</h1>
          <p class="lede">Start with a look. It colors the sidebar, New Tab and Settings, and you can change it any time.</p>
          <div class="looks" role="radiogroup" aria-label="Look" data-group="look">${looks}</div>
          <p class="look-desc" aria-live="polite"><strong data-look-name></strong> <span data-look-text></span></p>
          <div class="mode-row">
            <span id="mode-label">Appearance</span>
            <div class="seg" role="radiogroup" aria-labelledby="mode-label" data-group="mode">
              ${Object.entries(MODE_NAMES).map(([id, name]) => `<button type="button" role="radio" data-value="${id}" aria-checked="false" tabindex="-1">${name}</button>`).join('')}
            </div>
          </div>
        </section>

        <section class="step" data-step="tabs" aria-labelledby="h-tabs" hidden>
          <h1 id="h-tabs" tabindex="-1">Where should your tabs go?</h1>
          <p class="lede">The sidebar keeps long titles readable and adds spaces and favorites. Tabs across the top work like most browsers.</p>
          <div class="cards" role="radiogroup" aria-label="Tabs" data-group="tabs">
            <button type="button" role="radio" class="card" data-value="sidebar" aria-checked="false" tabindex="-1">
              <span class="card-art art-sidebar" aria-hidden="true"><i></i><i></i><i></i><b></b></span>
              <span class="card-name">Sidebar</span><small>Vertical tabs with spaces and favorites</small>
            </button>
            <button type="button" role="radio" class="card" data-value="top" aria-checked="false" tabindex="-1">
              <span class="card-art art-top" aria-hidden="true"><i></i><i></i><i></i><b></b></span>
              <span class="card-name">Across the top</span><small>Classic tabs in a row above the page</small>
            </button>
          </div>
          <div class="setup-option">
            <span class="setup-option-text">
              <strong id="float-label">Floating bar for New Tab</strong>
              <small id="float-desc">Search or type an address over the current page. A tab opens only when you choose a destination. Press Esc to cancel.</small>
            </span>
            <button type="button" class="switch" role="switch" aria-checked="false" aria-labelledby="float-label" aria-describedby="float-desc" data-act="float"></button>
          </div>
        </section>

        <section class="step" data-step="side" aria-labelledby="h-side" hidden>
          <h1 id="h-side" tabindex="-1">Which side for the sidebar?</h1>
          <p class="lede">Pick the side that feels natural. You can move it later in Settings under Layout.</p>
          <div class="cards" role="radiogroup" aria-label="Sidebar side" data-group="side">
            <button type="button" role="radio" class="card" data-value="left" aria-checked="false" tabindex="-1">
              <span class="card-art art-sidebar" aria-hidden="true"><i></i><i></i><i></i><b></b></span>
              <span class="card-name">Left</span>
            </button>
            <button type="button" role="radio" class="card" data-value="right" aria-checked="false" tabindex="-1">
              <span class="card-art art-sidebar art-right" aria-hidden="true"><i></i><i></i><i></i><b></b></span>
              <span class="card-name">Right</span>
            </button>
          </div>
          <div class="mode-row">
            <span id="address-label">Address bar</span>
            <div class="seg" role="radiogroup" aria-labelledby="address-label" data-group="address">
              <button type="button" role="radio" data-value="top" aria-checked="false" tabindex="-1">At the top</button>
              <button type="button" role="radio" data-value="sidebar" aria-checked="false" tabindex="-1">In the sidebar</button>
            </div>
          </div>
          <p class="look-desc" data-address-note></p>
        </section>

        <section class="step" data-step="import" aria-labelledby="h-import" hidden>
          <h1 id="h-import" tabindex="-1">Bring your bookmarks?</h1>
          <p class="lede">Copy bookmarks and history from another browser. Nothing is removed from it.</p>
          <p class="demo-note"><span class="demo-tag">Sample browsers</span> This demo reads nothing from your Mac.</p>
          <div class="sources" role="radiogroup" aria-label="Import from" data-group="import">
            ${sources}
            <button type="button" role="radio" class="source" data-value="none" aria-checked="false" tabindex="-1">
              <span class="source-mark" data-source="none" aria-hidden="true"></span>
              <span class="source-text"><strong>Start fresh</strong><small>Don’t import anything</small></span>
              <span class="radio-dot" aria-hidden="true"></span>
            </button>
          </div>
          <fieldset class="import-items" data-import-items>
            <legend class="visually-hidden">What to copy</legend>
            <label><input type="checkbox" data-item="bookmarks"> Bookmarks</label>
            <label><input type="checkbox" data-item="history"> History</label>
          </fieldset>
          <p class="field-note">Passwords come over separately: export a CSV and import it in Settings under Passwords.</p>
          <div class="import-run" data-import-run hidden>
            <div class="progress-bar" data-import-bar><i></i></div>
            <p class="status" role="status" data-import-status></p>
          </div>
        </section>

        <section class="step" data-step="ai" aria-labelledby="h-ai" hidden>
          <h1 id="h-ai" tabindex="-1">Add Breezer AI?</h1>
          <p class="lede">Ask questions from New Tab or the sidebar. Connect your own Codex or Claude account when you’re ready. Breezer works the same without it.</p>
          <div class="ai-choice" data-ai-choice>
            <div class="ai-actions" data-ai-actions>
              <button type="button" class="btn primary large" data-act="ai-install">Install Breezer AI</button>
              <button type="button" class="btn large" data-act="ai-skip" aria-describedby="ai-later">Continue without AI</button>
            </div>
            <p class="field-note">A small pack from this copy of Breezer. No models or apps are downloaded.</p>
            <p class="field-note" id="ai-later">You can install it later in Settings under Assistant.</p>
          </div>
          <div class="ai-progress" data-ai-progress hidden>
            <div class="ai-progress-head">
              <strong data-ai-stage>Verifying the package</strong>
              <span class="demo-tag">Simulated install</span>
              <span class="ai-pct" data-ai-pct>0%</span>
            </div>
            <div class="progress-bar" data-ai-bar><i></i></div>
            <p class="field-note" data-ai-progress-note>Installation continues while you finish setup.</p>
            <div class="ai-progress-actions">
              <button type="button" class="btn" data-act="ai-cancel">Cancel installation</button>
            </div>
          </div>
          <div class="ai-done" data-ai-done hidden>
            <p class="ai-done-line"><span class="ok">${icon('check', { size: 14 })}</span>Breezer AI is installed.</p>
            <button type="button" class="btn subtle" data-act="ai-remove">Remove Breezer AI</button>
          </div>
          <p class="status" role="status" data-ai-status></p>
        </section>

        <section class="step" data-step="name" aria-labelledby="h-name" hidden>
          <h1 id="h-name" tabindex="-1">What should Breezer AI call you?</h1>
          <p class="lede">The assistant greets you by this name. Leave it empty to stay anonymous.</p>
          <label class="field" for="ai-name"><span>Your name</span>
            <input id="ai-name" class="text-input" type="text" maxlength="80" autocomplete="off" spellcheck="false" placeholder="First name" aria-describedby="ai-name-note">
          </label>
          <p id="ai-name-note" class="field-note">Saved in this browser profile and sent with your AI requests.</p>
        </section>

        <section class="step" data-step="ready" aria-labelledby="h-ready" hidden>
          <h1 id="h-ready" tabindex="-1">Breezer is ready</h1>
          <p class="lede">Here’s your setup. Everything can be changed later in Settings.</p>
          <dl class="summary" data-summary></dl>
          <div class="tips" data-tips hidden>
            <h2>Try Breezer AI</h2>
            <ul>
              <li><kbd>Tab</kbd><span>In the New Tab search box, switch to asking Breezer</span></li>
              <li><kbd>⌘ K</kbd><span>Open or close the assistant panel</span></li>
            </ul>
          </div>
        </section>

      </div>

      <div class="setup-preview">
        <div class="preview-fit" data-preview-fit></div>
      </div>
    </main>

    <footer class="setup-nav">
      <button type="button" class="btn subtle large nav-back" data-act="back">Back</button>
      <ol class="rail" aria-label="Setup steps">${rail}</ol>
      <button type="button" class="btn primary large nav-next" data-act="next">Continue</button>
    </footer>
  </div>`;
}

// ------------------------------------------------------------------ radio groups

function syncRadios(group, value) {
  const radios = [...group.querySelectorAll('[role="radio"]')];
  let any = false;
  for (const radio of radios) {
    const on = radio.dataset.value === value;
    any ||= on;
    radio.setAttribute('aria-checked', String(on));
    radio.tabIndex = on ? 0 : -1;
  }
  if (!any && radios[0]) radios[0].tabIndex = 0;
}

function wireRadios(group, { columns = 0, onSelect, onConfirm }) {
  group.addEventListener('click', (event) => {
    const radio = event.target.closest('[role="radio"]');
    if (radio && group.contains(radio) && !radio.disabled) onSelect(radio.dataset.value);
  });
  group.addEventListener('keydown', (event) => {
    const radios = [...group.querySelectorAll('[role="radio"]:not([disabled])')];
    const at = radios.indexOf(document.activeElement);
    if (at < 0) return;
    // Enter on the choice that's already selected moves on, like submitting a form.
    if (event.key === 'Enter' && radios[at].getAttribute('aria-checked') === 'true' && onConfirm) {
      event.preventDefault();
      onConfirm();
      return;
    }
    const n = radios.length;
    const cols = columns || n;
    let to = null;
    if (event.key === 'ArrowRight') to = (at + 1) % n;
    else if (event.key === 'ArrowLeft') to = (at - 1 + n) % n;
    else if (event.key === 'ArrowDown') to = columns ? Math.min(n - 1, at + cols) : (at + 1) % n;
    else if (event.key === 'ArrowUp') to = columns ? Math.max(0, at - cols) : (at - 1 + n) % n;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = n - 1;
    if (to === null) return;
    event.preventDefault();
    radios[to].focus();
    onSelect(radios[to].dataset.value);
  });
}

// ------------------------------------------------------------------ mount

export function mountSetup(container, { go, finish, transition }) {
  container.innerHTML = template();
  const root = container.querySelector('.setup');
  const $ = (sel) => root.querySelector(sel);
  const preview = createWindow($('[data-preview-fit]'), { interactive: false });
  let importing = false;
  let importToken = 0;
  let aiNote = '';

  // -------------------------------------------------------------- preview fit
  // The preview is the real window at the size of this screen, scaled down, so
  // opening Breezer is one smooth zoom rather than a cut.
  const fit = $('[data-preview-fit]');
  const frame = root.querySelector('.setup-preview');
  function fitPreview() {
    const w = innerWidth, h = innerHeight;
    const box = frame.getBoundingClientRect();
    const scale = Math.min(box.width / w, box.height / h);
    fit.style.width = `${w}px`;
    fit.style.height = `${h}px`;
    fit.style.transform = `translate(-50%, -50%) scale(${scale})`;
    fit.style.setProperty('--preview-scale', String(scale));
  }
  const observer = new ResizeObserver(fitPreview);
  observer.observe(frame);
  addEventListener('resize', fitPreview);

  // -------------------------------------------------------------- wiring
  // Every press animates the preview: a look or appearance ripples out from
  // the control you pressed, layout changes morph the window in place.
  const focused = () => document.activeElement;
  const choose = (patch, origin = focused()) => {
    const nav = 'look' in patch || 'mode' in patch ? 'reveal' : 'morph';
    transition(() => store.set(patch), nav, { origin });
  };
  const pick = (group, field) => (value) => {
    const radio = group.querySelector(`[data-value="${value}"]`);
    if (store.get()[field] !== value) choose({ [field]: value }, radio);
  };
  for (const [field, columns] of [['look', 5], ['mode', 0], ['tabs', 0], ['side', 0], ['address', 0]]) {
    const group = $(`[data-group="${field}"]`);
    wireRadios(group, { columns, onSelect: pick(group, field), onConfirm: () => next() });
  }
  const importGroup = $('[data-group="import"]');
  wireRadios(importGroup, {
    onSelect: (from) => {
      if (importing || store.get().importFrom === from) return;
      transition(() => store.set({ importFrom: from }), 'morph', { origin: importGroup.querySelector(`[data-value="${from}"]`) });
    },
    onConfirm: () => next(),
  });
  for (const box of root.querySelectorAll('[data-item]')) {
    box.addEventListener('change', () => store.set(s => ({ importItems: { ...s.importItems, [box.dataset.item]: box.checked } })));
  }

  const nameInput = $('#ai-name');
  nameInput.addEventListener('input', () => store.set(s => ({ ai: { ...s.ai, name: nameInput.value.replace(/\s+/g, ' ').slice(0, 80) } })));
  nameInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); go(+1); } });

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-act], [data-go]');
    if (!target) return;
    if (target.dataset.go) { go(target.dataset.go); return; }
    const act = target.dataset.act;
    if (act === 'back') go(-1);
    else if (act === 'next') next();
    else if (act === 'skip') finish();
    else if (act === 'float') {
      transition(() => store.set(s => ({ prefs: { ...s.prefs, floatingBar: !s.prefs.floatingBar } })), 'morph', { origin: target });
    }
    else if (act === 'ai-install') {
      aiNote = '';
      transition(() => startAiInstall(), 'morph', { origin: target }).then(() => $('[data-act="ai-cancel"]')?.focus());
    } else if (act === 'ai-skip') {
      aiNote = '';
      cancelAiInstall({ choice: 'skip' });
      go(+1);
    } else if (act === 'ai-cancel') {
      aiNote = 'Installation cancelled.';
      transition(() => cancelAiInstall({ choice: null }), 'morph', { origin: target }).then(() => $('[data-act="ai-install"]')?.focus());
    } else if (act === 'ai-remove') {
      aiNote = 'Breezer AI was removed.';
      transition(() => { uninstallAi(); store.set(s => ({ ai: { ...s.ai, choice: null } })); }, 'morph', { origin: target }).then(() => $('[data-act="ai-install"]')?.focus());
    }
  });

  // Enter anywhere that isn't a control moves on.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    if (event.target.closest('button, input, a, textarea, select, [role="radio"]')) return;
    event.preventDefault();
    next();
  });

  // -------------------------------------------------------------- next

  function importDone(state) {
    const from = state.importFrom;
    if (!from || from === 'none') return true;
    const prev = state.imported;
    return prev && prev.from === from && prev.bookmarksOn === state.importItems.bookmarks && prev.historyOn === state.importItems.history;
  }

  function next() {
    const state = store.get();
    if (importing) return;
    if (state.step === 'import' && (!state.importFrom || state.importFrom === 'none')) {
      // Start fresh replaces anything an earlier visit imported.
      if (state.imported || state.importFrom !== 'none') store.set({ importFrom: 'none', imported: null });
      go(+1);
      return;
    }
    if (state.step === 'import' && !importDone(state)) { runImport(); return; }
    if (state.step === 'ai' && !state.ai.choice) return;
    if (state.step === 'ready') { finish(); return; }
    go(+1);
  }

  function runImport() {
    const state = store.get();
    if (importing) return;
    if (!state.importItems.bookmarks && !state.importItems.history) {
      store.set({ importFrom: 'none', imported: null });
      go(+1);
      return;
    }
    importing = true;
    const source = IMPORT_SOURCES.find(s => s.id === state.importFrom);
    const run = $('[data-import-run]');
    const bar = $('[data-import-bar]');
    const status = $('[data-import-status]');
    run.hidden = false;
    status.textContent = `Copying from ${source.name}…`;
    sync(store.get());
    const started = performance.now();
    const total = 1100;
    const token = ++importToken;
    const tick = () => {
      // Leaving the step (Back, the rail, browser history) abandons the copy.
      if (token !== importToken || store.get().step !== 'import') {
        importing = false;
        run.hidden = true;
        sync(store.get());
        return;
      }
      const p = Math.min(1, (performance.now() - started) / total);
      bar.style.setProperty('--p', String(p));
      if (p < 1) { requestAnimationFrame(tick); return; }
      importing = false;
      const items = store.get().importItems;
      store.set({ imported: { from: source.id, bookmarks: items.bookmarks ? source.bookmarks : 0, history: items.history ? source.history : 0, bookmarksOn: items.bookmarks, historyOn: items.history } });
      status.textContent = importSummary(store.get());
      go(+1);
    };
    requestAnimationFrame(tick);
  }

  // -------------------------------------------------------------- sync

  function importSummary(state) {
    const done = state.imported;
    if (!done) return '';
    const source = IMPORT_SOURCES.find(s => s.id === done.from);
    const parts = [];
    if (done.bookmarks) parts.push(`${done.bookmarks.toLocaleString()} bookmarks`);
    if (done.history) parts.push(`${done.history.toLocaleString()} history entries`);
    return `Copied ${parts.join(' and ')} from ${source.name}.`;
  }

  function summaryRows(state) {
    const look = LOOKS[state.look];
    const modeText = { system: 'matches your system', light: 'light', dark: 'dark' }[state.mode];
    const rows = [
      ['look', 'Look', `${look.name}, ${modeText}`],
      ['tabs', 'Tabs', state.tabs === 'top' ? 'Across the top' : `Sidebar on the ${state.side}, address bar ${state.address === 'sidebar' ? 'in the sidebar' : 'at the top'}`],
      ['tabs', 'New Tab', state.prefs.floatingBar ? 'Floating bar over the current page' : 'Opens a tab'],
    ];
    const source = state.imported ? IMPORT_SOURCES.find(s => s.id === state.imported.from) : null;
    rows.push(['import', 'Bookmarks', source ? `${state.imported.bookmarks.toLocaleString()} from ${source.name}` : 'Starting fresh']);
    const ai = state.ai;
    let aiText = 'Not installed. Install it later in Settings under Assistant.';
    if (ai.status === 'installing') aiText = `Installing, ${Math.round(ai.progress * 100)}%`;
    else if (ai.status === 'installed') aiText = ai.name ? `Installed, greets you as ${ai.name}` : 'Installed';
    rows.push(['ai', 'Breezer AI', aiText]);
    return rows;
  }

  function renderSummary(state) {
    const el = $('[data-summary]');
    const rows = summaryRows(state);
    // Update text in place so a progress tick never rebuilds a focused button.
    if (el.children.length !== rows.length) {
      el.innerHTML = rows.map(([step, term]) => `<div data-row="${step}"><dt>${term}</dt><dd><span data-value></span><button type="button" class="btn subtle change" data-go="${step}">Change<span class="visually-hidden"> ${term.toLowerCase()}</span></button></dd></div>`).join('');
    }
    rows.forEach(([step, , value], i) => {
      const row = el.children[i];
      if (row.dataset.row !== step) { row.dataset.row = step; row.querySelector('[data-go]').dataset.go = step; }
      row.querySelector('[data-value]').textContent = value;
    });
    $('[data-tips]').hidden = state.ai.choice !== 'install';
  }

  function syncAi(state) {
    const { ai } = state;
    $('[data-ai-choice]').hidden = ai.status !== 'none';
    $('[data-ai-progress]').hidden = ai.status !== 'installing';
    $('[data-ai-done]').hidden = ai.status !== 'installed';
    const skip = $('[data-act="ai-skip"]');
    skip.setAttribute('aria-pressed', String(ai.choice === 'skip'));
    $('[data-ai-stage]').textContent = ai.stage || 'Verifying the package';
    $('[data-ai-pct]').textContent = `${Math.round(ai.progress * 100)}%`;
    $('[data-ai-bar]').style.setProperty('--p', String(ai.progress));
    const status = $('[data-ai-status]');
    const text = ai.choice === 'skip' && ai.status === 'none' ? 'You chose to continue without AI.' : aiNote;
    if (status.textContent !== text) status.textContent = text;
  }

  function syncRail(state) {
    const steps = stepsFor(state);
    const current = steps.indexOf(state.step);
    const furthest = Math.max(current, steps.indexOf(state.furthest ?? 'look'));
    for (const li of root.querySelectorAll('.rail li')) {
      const id = li.dataset.step;
      const at = steps.indexOf(id);
      li.toggleAttribute('data-gone', at < 0);
      li.toggleAttribute('data-done', at >= 0 && at < current);
      const button = li.querySelector('button');
      button.tabIndex = at < 0 ? -1 : 0;
      button.disabled = at < 0 || at > furthest;
      if (at === current) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      // The current dot glides to the next step instead of jumping.
      button.querySelector('.rail-dot').style.viewTransitionName = at === current ? 'rail-current' : '';
      button.setAttribute('aria-label', at < 0 ? LABELS[id] : `${LABELS[id]}, step ${at + 1} of ${steps.length}`);
    }
  }

  function sync(state, meta = {}) {
    syncRadios($('[data-group="look"]'), state.look);
    syncRadios($('[data-group="mode"]'), state.mode);
    syncRadios($('[data-group="tabs"]'), state.tabs);
    syncRadios($('[data-group="side"]'), state.side);
    syncRadios($('[data-group="address"]'), state.address);
    $('[data-address-note]').textContent = state.address === 'sidebar'
      ? 'Moves address search into the sidebar. Hover at the top edge to show the toolbar.'
      : 'The address bar stays above the page, like most browsers.';
    syncRadios($('[data-group="import"]'), state.importFrom);
    $('[data-act="float"]').setAttribute('aria-checked', String(state.prefs.floatingBar));
    const look = LOOKS[state.look];
    $('[data-look-name]').textContent = `${look.name}.`;
    $('[data-look-text]').textContent = look.description;
    root.dataset.scheme = document.documentElement.dataset.scheme;

    const items = $('[data-import-items]');
    items.disabled = !state.importFrom || state.importFrom === 'none' || importing;
    for (const box of root.querySelectorAll('[data-item]')) box.checked = state.importItems[box.dataset.item];
    for (const radio of root.querySelectorAll('[data-group="import"] [role="radio"]')) radio.disabled = importing;
    if (!importing) {
      const run = $('[data-import-run]');
      const summary = importDone(state) && state.imported ? importSummary(state) : '';
      run.hidden = !summary;
      if (summary) { $('[data-import-bar]').style.setProperty('--p', '1'); $('[data-import-status]').textContent = summary; }
    }

    syncAi(state);
    if (document.activeElement !== nameInput && nameInput.value !== state.ai.name) nameInput.value = state.ai.name;
    renderSummary(state);
    syncRail(state);

    const nextBtn = $('[data-act="next"]');
    const steps = stepsFor(state);
    const at = steps.indexOf(state.step);
    $('[data-act="back"]').style.visibility = at <= 0 ? 'hidden' : 'visible';
    let label = 'Continue';
    if (state.step === 'import') label = importing ? 'Importing…' : importDone(state) ? 'Continue' : (state.importItems.bookmarks || state.importItems.history) ? 'Import and continue' : 'Continue';
    if (state.step === 'ready') label = 'Open Breezer';
    if (nextBtn.textContent !== label) nextBtn.textContent = label;
    nextBtn.disabled = importing;
    // The AI step moves on through its own two actions until one is chosen.
    nextBtn.hidden = state.step === 'ai' && !state.ai.choice;

    const hints = {
      aiOpen: (state.step === 'ai' || state.step === 'name') && state.ai.choice === 'install',
      floating: state.step === 'tabs' && state.prefs.floatingBar,
    };
    if (!meta.aiProgress) preview.update(state, { hints });
  }

  let entering = 0;
  function show(step) {
    for (const section of root.querySelectorAll('.step')) {
      section.hidden = section.dataset.step !== step;
      section.toggleAttribute('data-entering', !section.hidden);
    }
    root.dataset.step = step;
    clearTimeout(entering);
    entering = setTimeout(() => root.querySelector('.step[data-entering]')?.removeAttribute('data-entering'), 900);
  }

  function focusStep(step) {
    const heading = root.querySelector(`.step[data-step="${step}"] h1`);
    heading?.focus({ preventScroll: true });
    root.querySelector('.setup-copy').scrollTop = 0;
  }

  const unsubscribe = store.subscribe((state, prev, meta) => {
    if (state.phase !== 'setup') return;
    if (state.step !== root.dataset.step) { importToken++; show(state.step); }
    sync(state, meta);
  });

  show(store.get().step);
  sync(store.get());
  fitPreview();

  return {
    root,
    preview,
    focusStep,
    // Leaving setup stops a running import before the exit transition starts.
    cancelImport() { importToken++; },
    previewRect: () => preview.root.getBoundingClientRect(),
    destroy() {
      importToken++;
      unsubscribe();
      observer.disconnect();
      removeEventListener('resize', fitPreview);
      preview.destroy();
      container.innerHTML = '';
    },
  };
}
