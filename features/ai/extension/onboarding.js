// First run: the launch, then setup (first-run.html). The controls sit on a sail
// over the live sky, and a sample Breezer window beside them redraws for every
// choice. Choices are saved where the rest of Breezer already reads them: looks and
// layout through chrome.breezerPrivate, the sidebar's side and address search in
// their own settings, the name in breezerProfile. This page stores only its progress.
import { assistantState, findAccounts, installAssistant, mountAccounts, USAGE_NOTICE } from './assistant-component.js';
import { applyThemeLook, readThemeLook } from './browser-theme.js';
import { readExperiments, writeExperiments } from './experiment-preferences.js';
import { BEATS, createMusic, createWind, mountIntro, mountOverlay, skyFor } from './launch.js';
import { THEME_LOOKS, readAppearance } from './panel-theme.js';
import { createPasswordActions } from './passwords.js';
import { HAS_NATIVE_HELPER, PLATFORM } from './platform.js';
import { setRadioValue, wireRadioGroup } from './settings-controls.js';
import { SETUP_KEY, STEPS, normalizeSetup, saveSetup } from './setup-state.js';
import { LOOK_TONES, createWindow, esc, icon } from './setup-window.js';
import { USAGE_ENABLED } from './usage.js';
import { APPEARANCE_REV_KEY, normalizeAppearance, validateAppearancePatch } from './workspace-store.js';

export const PROFILE_KEY = 'breezerProfile';
export const NAME_MAX = 80;
export const cleanName = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
// The import card in Settings; finishing setup covers what it explains.
const IMPORT_CARD_KEY = 'settings.onboarding.v1';
const SIDE_PREF = 'helium.browser.vertical_right_aligned';
// Extension downloads, !bangs and blocklist updates wait for these two.
const SERVICES_PREF = 'helium.services.enabled', CONSENT_PREF = 'helium.services.user_consented';
const LABELS = { look: 'Look', tabs: 'Tabs', privacy: 'Privacy', import: 'Import', ai: 'Breezer AI', account: 'Your account', ready: 'Ready' };
const LOOK_ORDER = ['coast', 'night', 'mist', 'amber', 'dusk-sea', 'fjord', 'charcoal', 'plum', 'sage', 'umber'];
const COMPUTER = PLATFORM === 'mac' ? 'Mac' : 'computer';
const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const reduced = () => motion?.matches === true;
const errorText = (error) => (error instanceof Error ? error.message : String(error || 'Something went wrong.'));

// ------------------------------------------------------------------ the browser's side

function settingsCall(api, method, ...args) {
  return new Promise((resolve, reject) => {
    api.settingsPrivate[method](...args, (result) => {
      const failure = api.runtime?.lastError;
      if (failure) reject(new Error(failure.message)); else resolve(result);
    });
  });
}

// Each choice in the shape the page draws, and how to save one of them.
export function createChoices(api, { onError = () => {} } = {}) {
  const local = api.storage.local;
  const choices = { look: null, mode: 'system', tabs: 'sidebar', side: 'left', address: 'sidebar', floatingBar: false, usage: true, services: true, available: true };
  const setAppearance = async (patch) => {
    await api.breezerPrivate.setAppearance(validateAppearancePatch(patch));
    await local.set({ [APPEARANCE_REV_KEY]: Date.now() }).catch(() => {});
  };
  const setPref = async (key, value) => { if (await settingsCall(api, 'setPref', key, value, '') === false) throw new Error('The browser rejected the change.'); };
  const save = {
    look: (value) => applyThemeLook(value, { api }),
    mode: (value) => setAppearance({ colorMode: value }),
    tabs: (value) => setAppearance({ layout: value }),
    floatingBar: (value) => setAppearance({ floatingBar: value }),
    side: (value) => setPref(SIDE_PREF, value === 'right'),
    services: async (value) => { await setPref(SERVICES_PREF, value); await setPref(CONSENT_PREF, true); },
    address: (value) => writeExperiments(api, { sidebarSearch: value === 'sidebar' }),
    usage: (value) => local.set({ [USAGE_ENABLED]: value }),
  };
  async function read() {
    const readPref = (key) => (api.settingsPrivate?.getPref ? settingsCall(api, 'getPref', key).catch(() => null) : null);
    const [raw, experiments, side, services, usage] = await Promise.all([
      readAppearance(api).catch(() => null), readExperiments(api), readPref(SIDE_PREF), readPref(SERVICES_PREF),
      local.get(USAGE_ENABLED).catch(() => ({})),
    ]);
    const appearance = normalizeAppearance(raw);
    const { look } = await readThemeLook({ api, theme: raw ? appearance.theme : null }).catch(() => ({ look: null }));
    Object.assign(choices, {
      available: Boolean(raw), look, mode: appearance.colorMode, tabs: appearance.layout, floatingBar: appearance.floatingBar,
      side: side?.value === true ? 'right' : 'left', address: experiments.sidebarSearch ? 'sidebar' : 'top',
      usage: usage?.[USAGE_ENABLED] !== false, services: services?.value !== false,
    });
    return choices;
  }
  // Writes go to the browser one at a time. The page has already moved on, so a
  // refused one puts back what the browser really has.
  let writes = Promise.resolve();
  const set = (patch) => {
    writes = writes.then(async () => {
      for (const [field, value] of Object.entries(patch)) {
        try { await save[field](value); }
        catch (error) { await read(); onError(field, error); }
      }
    });
    return writes;
  };
  return { choices, read, set, flush: () => writes };
}

// ------------------------------------------------------------------ transitions

const html = document.documentElement;
let changing = false, sequence = 0, press = null;
addEventListener('pointerdown', (event) => { press = { x: event.clientX, y: event.clientY, at: performance.now() }; }, true);

function originPoint(origin) {
  if (press && performance.now() - press.at < 900) return press;
  const box = origin instanceof Element && origin !== document.body && origin.isConnected ? origin.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

// Runs a page change inside a view transition when motion is allowed. `nav` picks the
// choreography: forward and back between steps, reveal for a look (a circle grows from
// the control you pressed), morph for layout (parts glide on a spring).
// Resolves once the page has changed, so callers can move focus.
function transition(update, nav, origin) {
  if (changing || reduced() || typeof document.startViewTransition !== 'function') { update(); return Promise.resolve(); }
  const id = ++sequence;
  const from = nav === 'reveal' ? originPoint(origin) : null;
  html.dataset.nav = nav;
  const view = document.startViewTransition(() => {
    changing = true;
    try { update(); } finally { changing = false; }
  });
  if (from) {
    const r = Math.hypot(Math.max(from.x, innerWidth - from.x), Math.max(from.y, innerHeight - from.y));
    view.ready.then(() => html.animate({ clipPath: [`circle(0px at ${from.x}px ${from.y}px)`, `circle(${r}px at ${from.x}px ${from.y}px)`] },
      { duration: 760, easing: 'cubic-bezier(.45, 0, .1, 1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
  }
  view.finished.catch(() => {}).finally(() => { if (id === sequence) delete html.dataset.nav; });
  return view.updateCallbackDone.catch(() => {});
}

// ------------------------------------------------------------------ markup

const radio = (id, cls, inner, label = '') => `<button type="button" role="radio" class="${cls}" data-value="${id}" aria-checked="false"${label ? ` aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${inner}</button>`;
const seg = (group, label, options) => `<div class="seg" role="radiogroup" aria-labelledby="${label}" data-group="${group}">${Object.entries(options).map(([id, name]) => radio(id, '', name)).join('')}</div>`;
const toggle = (act, label, note) => `<button type="button" class="switch" role="switch" aria-checked="false" aria-labelledby="${label}" aria-describedby="${note}" data-act="${act}"></button>`;
const title = (id, text, lede) => `<h1 id="h-${id}" tabindex="-1">${text}</h1><p class="lede">${lede}</p>`;
const layoutCard = (id, name) => radio(id, 'layout', `<span class="layout-art" data-kind="${id}"><b data-look-art></b><i></i><i></i><i></i><i></i></span><span class="layout-name">${name}</span>`);
const fact = (name, head, body) => `<li>${icon(name, { size: 22 })}<span><strong>${head}</strong><small>${body}</small></span></li>`;

function stepMarkup(steps) {
  const bodies = {
    look: `${title('look', 'Pick your view', 'It sets the mood for the whole browser, from the sidebar to New Tab. Even this sky.')}
      <div class="slats" role="radiogroup" aria-label="Look" data-group="look">${LOOK_ORDER.map(id => radio(id, 'slat', `<span class="slat-art" data-look-thumb="${id}"><i></i></span>`, THEME_LOOKS[id].name)).join('')}</div>
      <p class="look-desc" aria-live="polite"><strong data-look-name></strong><span data-look-text></span></p>
      <div class="rows"><div class="row-line"><strong id="mode-label">Appearance</strong>${seg('mode', 'mode-label', { system: 'Match system', light: 'Light', dark: 'Dark' })}</div></div>`,
    tabs: `${title('tabs', 'Where should tabs live?', 'Down the side, titles stay readable however many you open. Across the top is the way you already know.')}
      <div class="layouts" role="radiogroup" aria-label="Tabs" data-group="layout">${layoutCard('left', 'Left side')}${layoutCard('right', 'Right side')}${layoutCard('top', 'Across the top')}</div>
      <div class="rows">
        <div class="row-line" data-address-row><span><strong id="address-label">Address bar</strong><small data-address-note></small></span>${seg('address', 'address-label', { top: 'At the top', sidebar: 'In the sidebar' })}</div>
        <div class="row-line"><span><strong id="float-label">Floating bar for New Tab</strong><small id="float-desc">Search over the page you’re on. A tab opens only when you pick somewhere to go.</small></span>${toggle('float', 'float-label', 'float-desc')}</div>
      </div>`,
    privacy: `${title('privacy', 'Ads and trackers stop here', 'Breezer blocks them from your very first page, with a built-in blocker based on uBlock Origin. There’s nothing to install.')}
      <button type="button" class="btn large" data-act="ads">See this page without blocking</button>
      <ul class="facts">
        ${fact('laptop', `Your browsing stays on this ${COMPUTER}`, 'History, passwords and open tabs live in your profile here.')}
        ${fact('box', 'Sites are kept apart', `Chromium’s sandbox separates sites from each other and from your ${COMPUTER}.`)}
      </ul>
      <div class="rows">
        <div class="row-line"><span><strong id="services-label">Connect to Breezer services</strong><small id="services-desc">Extension downloads, !bangs and blocklist updates. They stop working without it.</small></span>${toggle('services', 'services-label', 'services-desc')}</div>
        <div class="row-line"><span><strong id="usage-label">Share basic usage statistics</strong><small id="usage-desc">Active time and a random ID that changes monthly. Never sites, searches or pages.</small></span>${toggle('usage', 'usage-label', 'usage-desc')}</div>
      </div>`,
    import: `${title('import', 'Bring your old browser', 'Everything is copied, never moved. Your old browser stays exactly as it is.')}
      <div class="sources">
        <button type="button" class="source" data-act="import" data-to="browserImport">${icon('reload', { size: 24 })}<span class="source-text"><strong>Copy from another browser</strong><small>Bookmarks, history and more. Breezer lists the browsers it finds.</small></span>${icon('chevron', { size: 18 })}</button>
        <button type="button" class="source" data-act="import" data-to="import">${icon('lock', { size: 24 })}<span class="source-text"><strong>Passwords</strong><small>From a CSV file you exported from your old browser.</small></span>${icon('chevron', { size: 18 })}</button>
        <button type="button" class="source" data-act="import" data-to="file">${icon('folder', { size: 24 })}<span class="source-text"><strong>Saved links from a file</strong><small>A bookmarks export from Chrome, Safari, Firefox, Zen and others.</small></span>${icon('chevron', { size: 18 })}</button>
      </div>
      <p class="status" role="status" data-import-status></p>
      <p class="status danger" role="alert" data-import-error></p>
      <p class="field-note">Each one opens in its own tab. Come back to this one when you’re done, or do it later in Settings.</p>`,
    ai: `${title('ai', 'An assistant, if you want one', 'Ask about the page you’re reading or hand over a chore. It runs on your own Codex or Claude plan and uses that plan’s limits. Breezer is complete without it.')}
      <div data-ai="none"><button type="button" class="btn primary large" data-act="ai-install">Install Breezer AI</button>
        <p class="field-note">A small pack that’s already inside this copy of Breezer. You can also add it later in Settings under Assistant.</p></div>
      <div class="ai-box ai-line" data-ai="installing" hidden><strong><span class="spinner"></span>Verifying the package…</strong><button type="button" class="btn subtle" data-act="ai-cancel">Cancel</button></div>
      <div class="ai-box ai-line" data-ai="installed" hidden><strong><span class="ok">${icon('check', { size: 14 })}</span>Breezer AI is installed</strong></div>
      <label class="field" data-ai="installed" hidden><span>What should it call you?</span>
        <input id="setup-name" class="text-input" type="text" maxlength="${NAME_MAX}" autocomplete="off" spellcheck="false" placeholder="First name, or leave it empty" aria-describedby="setup-name-note">
        <small id="setup-name-note" class="field-note">Saved in this browser profile and sent with your AI requests.</small></label>
      <p class="status" role="status" data-ai-status></p>`,
    account: `${title('account', 'Connect your account', USAGE_NOTICE)}
      <div data-accounts></div>`,
    ready: `${title('ready', 'You’re all set', 'Here’s your Breezer. Change anything later in Settings.')}
      <dl class="summary" data-summary></dl>`,
  };
  return steps.map(id => `<section class="step" data-step="${id}" aria-labelledby="h-${id}" hidden>${bodies[id]}</section>`).join('');
}

const markup = (steps) => `<div class="setup">
    <div class="setup-preview" aria-hidden="true"><div class="preview-fit" data-fit></div><div class="preview-air" data-air></div></div>
    <main class="sheet">
      <svg class="sheet-sail" aria-hidden="true" preserveAspectRatio="none">
        <defs><linearGradient id="sail-shade" gradientUnits="userSpaceOnUse" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".34"/><stop offset=".35" stop-color="#000" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs>
        <path class="sail-shade" fill="url(#sail-shade)"/><path class="sail"/><path class="sail-hem"/>
      </svg>
      <button type="button" class="btn subtle setup-skip" data-act="skip">Skip setup</button>
      <div class="setup-copy">${stepMarkup(steps)}</div>
      <footer class="setup-nav">
        <button type="button" class="btn subtle large nav-back" data-act="back" aria-label="Back">${icon('back', { size: 18 })}</button>
        <ol class="rail" aria-label="Setup steps">${steps.map((id) => `<li data-step="${id}"><button type="button" class="rail-btn" data-go="${id}" title="${LABELS[id]}"><span class="rail-dash"></span></button></li>`).join('')}</ol>
        <button type="button" class="btn primary large nav-next" data-act="next">Continue</button>
      </footer>
      <p class="status danger setup-error" role="alert" data-error></p>
    </main>
  </div>`;

// How much of the sample window each step shows. `size` is the window's scale; the
// point (fx, fy) of the window lands on (ax, ay) of the open sky, and `whole` keeps
// it from spilling past the edge of a narrow one.
function shot({ step, tabs, side, floatingBar }) {
  const right = tabs === 'sidebar' && side === 'right';
  if (step === 'tabs') {
    if (floatingBar) return right ? { size: .74, fx: .5, fy: .5, ax: .515, ay: .5, whole: .93 } : { size: .74, fx: .5, fy: .5, ax: .53, ay: .56 };
    return right ? { size: .86, fx: 1, fy: 0, ax: .92, ay: .13 } : { size: .86, fx: 0, fy: 0, ax: .09, ay: .13 };
  }
  if (step === 'privacy') return { size: .74, fx: .5, fy: .5, ax: .515, ay: .5, whole: .93 };
  if (step === 'import') return right ? { size: .92, fx: 1, fy: 0, ax: .92, ay: .11 } : { size: .92, fx: 0, fy: 0, ax: .09, ay: .11 };
  if (step === 'ai' || step === 'account') return right ? { size: .78, fx: 0, fy: .5, ax: .09, ay: .5 } : { size: .78, fx: 1, fy: .5, ax: .93, ay: .5 };
  if (step === 'ready') return { size: .6, fx: .5, fy: .5, ax: .5, ay: .5, whole: .84 };
  return { size: .7, fx: 0, fy: .5, ax: .09, ay: .5 };
}

// ------------------------------------------------------------------ setup

function mountSetup(container, { api, wind, steps, choices, set, flush, assistant, savedName, startAt, onStep, onFinish }) {
  container.innerHTML = markup(steps);
  const root = container.firstElementChild;
  const $ = (selector) => root.querySelector(selector);
  const $$ = (selector) => [...root.querySelectorAll(selector)];
  const sheet = $('.sheet'), fit = $('[data-fit]'), air = $('[data-air]');
  const sample = createWindow(fit, { reduced });
  const passwords = createPasswordActions({ api });
  const nameInput = $('#setup-name');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let index = Math.max(0, steps.indexOf(startAt)), furthest = index;
  let install = null, finishing = false, entering = 0, aiNote = '';
  // The launch opens on Coast, so setup starts there until another look is chosen.
  const view = { look: choices.look ?? 'coast', ai: { status: assistant ? 'installed' : 'none', name: savedName, accounts: null } };
  if (nameInput) nameInput.value = savedName;
  // The account step only makes sense once Breezer AI is installed.
  const included = (step) => step !== 'account' || view.ai.status === 'installed';
  let checked = false;
  const accounts = $('[data-accounts]') && mountAccounts($('[data-accounts]'), { check: checkAccounts, changed: (ready) => { view.ai.accounts = ready; if (checked) sync(); } });
  async function checkAccounts() {
    checked = true;
    accounts.busy();
    accounts.show(await findAccounts(api, assistant).catch(() => null));
  }

  const scheme = () => (choices.mode === 'system' ? (dark.matches ? 'dark' : 'light') : choices.mode);
  const state = () => ({ step: steps[index], look: view.look, scheme: scheme(), tabs: choices.tabs, side: choices.side, address: choices.address, floatingBar: choices.floatingBar, ai: view.ai });

  // ---------------------------------------------------------------- the sail
  // The sheet's edge is cloth. It breathes a little, and fills when you move on.
  const paths = [$('.sail-shade'), $('.sail'), $('.sail-hem')], shade = $('#sail-shade'), sail = { bulge: 0, speed: 0 };
  function drawSail(t, dt) {
    const w = sheet.offsetWidth, h = sheet.offsetHeight, still = reduced(), reach = 90;
    if (!w) return;
    if (dt) { sail.speed += (-sail.bulge * 60 - sail.speed * 6.2) * dt; sail.bulge += sail.speed * dt; }
    const belly = still ? 26 : 26 + 5 * Math.sin(t * .7) + sail.bulge;
    let line = '';
    for (let i = 0; i <= 48; i++) {
      const v = i / 48, ripple = still ? 0 : Math.sin(v * 7 - t * 1.5) * (1.6 + Math.abs(sail.bulge) * .07) * Math.sin(v * Math.PI);
      line += `${i ? 'L' : ''}${(w + Math.sin(v * Math.PI) * belly + ripple).toFixed(2)} ${(v * h).toFixed(1)}`;
    }
    shade.setAttribute('x1', String(w)); shade.setAttribute('x2', String(w + reach));
    paths[0].setAttribute('d', `M${line}L${w + reach} ${h}L${w + reach} 0Z`);
    paths[1].setAttribute('d', `M0 0L${line}L0 ${h}Z`);
    paths[2].setAttribute('d', `M${line}`);
  }
  const unhook = wind.onFrame(drawSail);
  const fill = (k = 1) => { if (!reduced()) { sail.speed += 260 * k; wind.gust(.5 * Math.abs(k)); } };

  // ---------------------------------------------------------------- drawing
  // The sample is the size of this page, scaled down, so opening Breezer is one
  // smooth move rather than a cut.
  function aim() {
    const w = innerWidth, h = innerHeight, left = sheet.offsetWidth, sky = w - left, to = shot(state());
    // The sample's shadows divide by its scale, and a narrow window has no open sky left.
    const size = Math.max(.1, to.whole ? Math.min(to.size, sky * to.whole / w) : to.size);
    fit.style.width = `${w}px`; fit.style.height = `${h}px`;
    fit.style.transform = `translate(${(left + to.ax * sky - to.fx * w * size).toFixed(2)}px, ${(to.ay * h - to.fy * h * size).toFixed(2)}px) scale(${size})`;
    fit.style.setProperty('--k', String(size));
  }
  function summary() {
    const modeText = { system: 'matching your system', light: 'light', dark: 'dark' }[choices.mode];
    const rows = [
      ['look', 'Look', `${THEME_LOOKS[view.look].name}, ${modeText}`],
      ['tabs', 'Tabs', choices.tabs === 'top' ? 'Across the top' : `Sidebar on the ${choices.side}`],
      ['privacy', 'Privacy', choices.usage ? 'Blocking on, usage statistics shared' : 'Blocking on, nothing shared'],
    ];
    if (steps.includes('ai')) rows.push(['ai', 'Breezer AI', view.ai.status !== 'installed' ? 'Not installed' : view.ai.name ? `Installed, calls you ${view.ai.name}` : 'Installed']);
    if (view.ai.accounts) rows.push(['account', 'AI account', view.ai.accounts.join(' and ') || 'Not connected yet']);
    const row = (act, term, value, button) => `<div><dt>${term}</dt><dd><span>${esc(value)}</span><button type="button" class="change" ${act}>${button}<span class="visually-hidden"> ${term}</span></button></dd></div>`;
    $('[data-summary]').innerHTML = rows.map(([id, term, value]) => row(`data-go="${id}"`, term, value, 'Change')).join('')
      + row('data-act="default"', 'Default browser', 'Open links from other apps here', 'Choose');
  }
  function sync() {
    const now = state(), step = now.step, tones = LOOK_TONES[now.look][now.scheme];
    html.dataset.scheme = now.scheme;
    html.dataset.side = now.side;
    html.style.colorScheme = now.scheme;
    wind.sky(skyFor(LOOK_TONES[now.look], now.scheme), { instant: changing });
    for (const [name, value] of Object.entries(tones)) html.style.setProperty(`--look-${name}`, value);
    setRadioValue($('[data-group="look"]'), now.look);
    setRadioValue($('[data-group="mode"]'), choices.mode);
    setRadioValue($('[data-group="layout"]'), now.tabs === 'top' ? 'top' : now.side);
    setRadioValue($('[data-group="address"]'), now.address);
    $('[data-look-name]').textContent = THEME_LOOKS[now.look].name;
    $('[data-look-text]').textContent = THEME_LOOKS[now.look].description;
    for (const art of $$('[data-look-art]')) art.dataset.lookThumb = now.look;
    $('[data-address-row]').hidden = now.tabs === 'top';
    $('[data-address-note]').textContent = now.address === 'sidebar' ? 'With the toolbar’s buttons, so there is no bar above the page.' : 'Above the page, like most browsers.';
    $('[data-act="float"]').setAttribute('aria-checked', String(now.floatingBar));
    $('[data-act="services"]').setAttribute('aria-checked', String(choices.services));
    $('[data-act="usage"]').setAttribute('aria-checked', String(choices.usage));
    $('[data-act="ads"]').textContent = sample.adsShown ? 'Turn blocking back on' : 'See this page without blocking';
    for (const el of $$('[data-ai]')) el.hidden = el.dataset.ai !== view.ai.status;
    if (nameInput) $('[data-ai-status]').textContent = view.ai.status === 'none' ? aiNote : '';
    if (step === 'ready') summary();
    const shown = steps.filter(included);
    for (const [i, item] of $$('.rail li').entries()) {
      const button = item.firstElementChild;
      item.hidden = !included(steps[i]);
      button.setAttribute('aria-label', `${LABELS[steps[i]]}, step ${shown.indexOf(steps[i]) + 1} of ${shown.length}`);
      item.toggleAttribute('data-done', i < index);
      button.disabled = i > furthest || Boolean(install);
      if (i === index) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
    }
    const next = $('.nav-next');
    // Quiet means "move on without this", so it never looks like the main action.
    const quiet = (step === 'ai' && view.ai.status !== 'installed') || (step === 'account' && !view.ai.accounts?.length);
    next.textContent = step === 'ready' ? 'Open Breezer' : !quiet ? 'Continue' : step === 'ai' ? 'Continue without AI' : 'Do this later';
    next.classList.toggle('primary', !quiet);
    for (const button of $$('[data-act="next"], [data-act="back"], [data-act="skip"]')) button.disabled = finishing || Boolean(install);
    $('.nav-back').style.visibility = index ? 'visible' : 'hidden';
    $('.setup-skip').hidden = step === 'ready';
    sample.update(now);
    aim();
  }
  function show() {
    const step = steps[index];
    for (const section of $$('.step')) section.hidden = section.dataset.step !== step;
    root.dataset.step = step;
    root.dataset.entering = '';
    clearTimeout(entering);
    entering = setTimeout(() => delete root.dataset.entering, 1100);
    $('.setup-copy').scrollTop = 0;
    sample.stopAds(air);
    sync();
    if (step === 'account' && !checked) void checkAccounts();
    if (step === 'privacy') sample.blowAds(air, { wait: reduced() ? 0 : 1500, onGust: gustAds });
  }
  const gustAds = () => { fill(-.5); wind.gust(1); };
  const focusStep = () => root.querySelector('.step:not([hidden]) h1').focus({ preventScroll: true });
  const showError = (text) => { $('[data-error]').textContent = text; };

  // ---------------------------------------------------------------- moving
  function go(target) {
    let to = typeof target === 'number' ? index + target : steps.indexOf(target);
    if (typeof target === 'number' && steps[to] && !included(steps[to])) to += target;
    if (to < 0 || to >= steps.length || to === index || finishing || install) return;
    const from = steps[index], forward = to > index;
    // Moving on from the first step keeps the look on show, even if it was never pressed.
    if (from === 'look' && forward) keepLook();
    // Nothing connects until you've seen the choice and moved on from it. After
    // that, a change counts whichever way you leave.
    if (from === 'privacy' && (forward || furthest > index)) void set({ services: choices.services });
    if (from === 'ai') saveName();
    showError('');
    transition(() => { index = to; furthest = Math.max(furthest, to); show(); focusStep(); }, forward ? 'forward' : 'back');
    fill(forward ? 1 : -.6);
    onStep(steps[to]);
    const announce = document.getElementById('announce');
    const shown = steps.filter(included);
    if (announce) announce.textContent = `${LABELS[steps[to]]}, step ${shown.indexOf(steps[to]) + 1} of ${shown.length}`;
  }
  const keepLook = () => { if (choices.look !== view.look) { choices.look = view.look; void set({ look: view.look }); } };
  function next() {
    if (finishing || install) return;
    if (index < steps.length - 1) go(+1);
    else void finish();
  }
  async function finish({ skipped = false } = {}) {
    if (finishing || install) return;
    finishing = true;
    if (!skipped) keepLook();
    saveName();
    sync();
    try {
      await flush();
      await onFinish({ skipped, open });
    } catch (error) {
      finishing = false;
      sync();
      showError(`Couldn’t save your setup. ${errorText(error)} Try again.`);
    }
  }
  // The sheet sails off and the sample grows into the whole page, where the real
  // Breezer takes its place.
  async function open() {
    if (reduced()) return;
    sample.stopAds(air);
    wind.gust(1);
    const leave = sheet.animate([{ transform: 'none' }, { transform: `translateX(${-sheet.offsetWidth - 160}px)` }], { duration: 620, easing: 'cubic-bezier(.6, 0, .8, .4)', fill: 'forwards' });
    const grow = fit.animate([{ transform: fit.style.transform }, { transform: 'none' }], { duration: 820, delay: 90, easing: 'cubic-bezier(.45, 0, .1, 1)', fill: 'forwards' });
    root.dataset.opening = '';
    await Promise.all([leave.finished, grow.finished]).catch(() => {});
  }

  // ---------------------------------------------------------------- controls
  // A look or appearance ripples out from the control you pressed; layout changes
  // morph the window in place.
  const choose = (patch, nav, origin) => {
    transition(() => {
      if (patch.look) view.look = patch.look;
      Object.assign(choices, patch);
      sync();
    }, nav, origin);
    void set(patch);
  };
  for (const [group, nav, patchFor] of [
    ['look', 'reveal', (value) => ({ look: value })],
    ['mode', 'reveal', (value) => ({ mode: value })],
    ['address', 'morph', (value) => ({ address: value })],
    ['layout', 'morph', (value) => (value === 'top' ? { tabs: 'top' } : { tabs: 'sidebar', side: value })],
  ]) {
    const el = $(`[data-group="${group}"]`);
    wireRadioGroup(el, (value) => {
      const patch = patchFor(value);
      for (const field of Object.keys(patch)) if (choices[field] === patch[field]) delete patch[field];
      if (Object.keys(patch).length) choose(patch, nav, el.querySelector(`[data-value="${value}"]`));
    });
  }

  function saveName() {
    if (!nameInput || view.ai.status !== 'installed') return;
    const name = cleanName(nameInput.value);
    nameInput.value = view.ai.name = name;
    if (name === savedName) return;
    savedName = name;
    void set({ name });
  }
  nameInput?.addEventListener('input', () => { view.ai.name = nameInput.value.slice(0, NAME_MAX); sample.update(state()); });

  async function installAi() {
    if (install) return;
    const operation = install = new AbortController();
    aiNote = '';
    await transition(() => { view.ai.status = 'installing'; sync(); }, 'morph');
    const cancel = $('[data-act="ai-cancel"]');
    cancel.disabled = false;
    cancel.focus();
    let failure = '';
    try { assistant = await installAssistant(api, operation.signal, () => { cancel.disabled = true; }); }
    catch (error) {
      failure = operation.signal.aborted ? 'Installation cancelled.'
        : error?.name === 'TimeoutError' ? 'The local helper didn’t respond. Try again.'
          : /verify/.test(error?.message ?? '') ? error.message : 'Couldn’t install Breezer AI. Check free space and try again.';
    }
    install = null;
    aiNote = failure;
    await transition(() => { view.ai.status = failure ? 'none' : 'installed'; sync(); }, 'morph');
    if (failure) $('[data-act="ai-install"]').focus();
    else { nameInput.focus(); fill(.8); }
  }

  async function openImport(button) {
    const status = $('[data-import-status]'), error = $('[data-import-error]');
    status.textContent = error.textContent = '';
    button.disabled = true;
    try {
      if (button.dataset.to === 'file') await api.tabs.create({ url: api.runtime.getURL('browser-import.html'), active: true });
      else await passwords.open(button.dataset.to);
      // Opening a page is not an import; people check the result there.
      status.textContent = 'Opened in a new tab. Come back here when you’re done.';
    } catch (failure) {
      error.textContent = `${errorText(failure)} You can also import later from Settings.`;
    } finally { button.disabled = false; }
  }

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-act], [data-go]');
    if (!target) return;
    if (target.dataset.go) { go(target.dataset.go); return; }
    const act = target.dataset.act;
    if (act === 'back') go(-1);
    else if (act === 'next') next();
    else if (act === 'skip') void finish({ skipped: true });
    else if (act === 'float') choose({ floatingBar: !choices.floatingBar }, 'morph', target);
    else if (act === 'services') { choices.services = !choices.services; sync(); }
    else if (act === 'usage') { choices.usage = !choices.usage; void set({ usage: choices.usage }); sync(); }
    else if (act === 'ads') { if (sample.adsShown) sample.blowAds(air, { wait: 60, onGust: gustAds }); else sample.showAds(air); sync(); }
    else if (act === 'import') void openImport(target);
    else if (act === 'ai-install') void installAi();
    else if (act === 'ai-cancel') install?.abort();
    else if (act === 'default') api.tabs.create({ url: 'chrome://settings/defaultBrowser' }).catch(() => showError('Couldn’t open default browser settings. You’ll find them in Settings.'));
  });
  // Enter moves on from anywhere that has nothing better to do with it: the page
  // itself, the name, or a choice that's already made.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.defaultPrevented || event.repeat) return;
    const made = event.target.closest('[role="radio"][aria-checked="true"]');
    if (!made && event.target !== nameInput && event.target.closest('button, a, summary')) return;
    event.preventDefault();
    next();
  });
  const onScheme = () => { if (choices.mode === 'system') transition(sync, 'reveal'); };
  dark.addEventListener('change', onScheme);
  const onResize = () => { aim(); drawSail(wind.now(), 0); };
  addEventListener('resize', onResize);
  addEventListener('pagehide', () => install?.abort(), { once: true });

  // ---------------------------------------------------------------- arrival
  // After the headline blows away the sail unfurls and the window sails in.
  function arrive() {
    if (reduced()) return;
    sail.bulge = 70; sail.speed = 0;
    sheet.animate([{ transform: `translateX(${-sheet.offsetWidth - 140}px)` }, { transform: 'none' }], { duration: 980, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' });
    fit.animate([
      { transform: `translate(${innerWidth * 1.04}px, ${innerHeight * .3}px) rotate(5deg) scale(.62)`, opacity: .4 },
      { transform: fit.style.transform, opacity: 1 },
    ], { duration: 1350, delay: 160, easing: 'cubic-bezier(.14, 1, .28, 1)', fill: 'backwards' });
    [...$$('.step:not([hidden]) > *'), $('.setup-nav'), $('.setup-skip')].forEach((el, i) => {
      el.animate([{ opacity: 0, transform: 'translateX(-46px)' }, { opacity: 1, transform: 'none' }], { duration: 760, delay: 260 + i * 65, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' });
    });
    $$('.slat').forEach((el, i) => el.animate([{ transform: 'translateY(46px) scaleY(.5)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 820, delay: 430 + i * 42, easing: 'cubic-bezier(.2, 1.25, .35, 1)', fill: 'backwards' }));
  }

  show();
  drawSail(wind.now(), 0);
  return {
    root, arrive, focusStep, next, go, finish,
    get step() { return steps[index]; },
    // The browser refused a change: draw what it really has and say so.
    refused(field, error) {
      if (field === 'look') view.look = choices.look ?? view.look;
      sync();
      showError(`Couldn’t change that setting. ${errorText(error)}`);
    },
    unavailable() { showError('Looks and layout need Breezer’s browser integration, which didn’t answer. You can change them later in Settings.'); },
    destroy() { unhook(); dark.removeEventListener('change', onScheme); removeEventListener('resize', onResize); root.remove(); },
  };
}

// ------------------------------------------------------------------ the page

export async function mountFirstRun({ api = globalThis.chrome, container = document.getElementById('welcome'), canvas = document.getElementById('sky') } = {}) {
  const local = api.storage.local;
  const saved = await local.get([SETUP_KEY, PROFILE_KEY]).catch(() => ({}));
  const profile = saved[PROFILE_KEY] && typeof saved[PROFILE_KEY] === 'object' ? saved[PROFILE_KEY] : {};
  const progress = normalizeSetup(saved[SETUP_KEY]);
  const assistant = await assistantState(api);
  const steps = STEPS.filter(step => step !== 'welcome' && (!['ai', 'account'].includes(step) || HAS_NATIVE_HELPER));
  let setup = null;
  const store = createChoices(api, { onError: (field, error) => setup?.refused(field, error) });
  await store.read();

  const wind = createWind(canvas);
  canvas.classList.toggle('flat', !wind.ok);
  const remember = (step) => { if (!progress.completed) void saveSetup(local, { step, completed: false }).catch(() => {}); };

  async function finish({ skipped, open }) {
    await saveSetup(local, { step: 'ready', completed: true, skipped }, skipped ? {} : { [IMPORT_CARD_KEY]: { dismissed: true } });
    await open();
    // Turn this tab into a new tab, so closing setup never closes the only window.
    try {
      const current = await api.tabs?.getCurrent?.();
      if (current?.id != null) { await api.tabs.update(current.id, { url: 'chrome://newtab/' }); return; }
    } catch { /* fall through */ }
    location.assign(api.runtime?.getURL?.('newtab.html') ?? 'newtab.html');
  }
  // The name shares the queue with every other choice, so finishing waits for it.
  const set = ({ name, ...patch }) => (name === undefined ? store.set(patch) : saveName(name));
  let names = Promise.resolve();
  function saveName(name) {
    names = names.catch(() => {}).then(async () => {
      const current = (await local.get(PROFILE_KEY))[PROFILE_KEY];
      await local.set({ [PROFILE_KEY]: { name, context: typeof current?.context === 'string' ? current.context : '' } });
    });
    return names.catch(() => {});
  }
  function begin(startAt, { arriving = false } = {}) {
    html.dataset.phase = 'setup';
    document.title = 'Set up Breezer';
    wind.full = true; wind.quality = .5; wind.start();
    const mount = () => {
      setup = mountSetup(container, {
        api, wind, steps, choices: store.choices, set, flush: () => Promise.all([store.flush(), names]),
        assistant, savedName: typeof profile.name === 'string' ? profile.name : '',
        startAt, onStep: remember, onFinish: finish,
      });
    };
    mount();
    if (!store.choices.available) setup.unavailable();
    setup.focusStep();
    if (arriving) setup.arrive();
    container.dataset.ready = 'true';
    return setup;
  }

  const reached = progress.step === 'account' && !assistant ? 'ai' : progress.step;
  const resume = progress.completed ? null : steps.includes(reached) ? reached : null;
  wind.still = reduced();
  motion?.addEventListener('change', () => { wind.still = reduced(); });
  if (resume) return begin(resume);

  html.dataset.phase = 'welcome';
  html.dataset.scheme = 'light';
  wind.quality = .75;
  // The launch always opens on Coast by day; setup follows the chosen look.
  wind.sky(skyFor(LOOK_TONES.coast, 'light'), { instant: true });
  const epoch = reduced() ? null : await startOverDesktop(api);
  wind.start();
  wind.restart(epoch ?? Date.now() + 120);
  const music = reduced() ? null : createMusic(wind);
  const intro = mountIntro(container, {
    wind, music, reduced: reduced(), overDesktop: epoch !== null,
    onDone: () => {
      remember('look');
      intro.destroy({ linger: 700 });
      begin('look', { arriving: true });
    },
  });
  addEventListener('pagehide', () => music?.stop(), { once: true });
  container.dataset.ready = 'true';
  return { wind, music, intro, get setup() { return setup; } };
}

// On a Mac's very first launch the browser keeps its window out of sight and plays the
// orb over the desktop. It answers with the clock both pages share; anywhere else, or
// if it can't, the same launch plays inside this page.
async function startOverDesktop(api) {
  if (typeof api.breezerPrivate?.beginLaunch !== 'function') return null;
  try {
    const { epoch } = await api.breezerPrivate.beginLaunch();
    return Number.isFinite(epoch) && epoch > 0 ? epoch : null;
  } catch { return null; }
}

function mountDesktop(api, query) {
  html.dataset.phase = 'overlay';
  const [x, y, w, h, r] = (query.get('rect') ?? '').split(',').map(Number);
  const tell = (stage) => { void Promise.resolve(api.breezerPrivate.finishLaunch(stage)).catch(() => {}); };
  return mountOverlay(document.getElementById('sky'), {
    rect: { x, y, w, h, r }, epoch: Number(query.get('epoch')), sky: skyFor(LOOK_TONES.coast, 'light'),
    handoff: () => tell('handoff'), done: () => tell('done'),
  });
}

if (document.getElementById('welcome') && globalThis.chrome?.storage) {
  const overlay = location.hash.startsWith('#overlay?') ? new URLSearchParams(location.hash.slice(9)) : null;
  globalThis.breezerFirstRun = overlay ? mountDesktop(globalThis.chrome, overlay)
    : mountFirstRun().catch((error) => { console.error(error); document.getElementById('welcome').textContent = 'Setup couldn’t load. Reload to try again, or open a new tab to start browsing.'; });
}
export { BEATS };
