// The shell: which phase is on screen (setup, Breezer, a simulated restart),
// browser history for every step, and the view transitions that tie them.

import { store, prefersReducedMotion, resolvedScheme, runSetupAgain } from './store.js';
import { mountSetup, stepsFor, LABELS } from './setup.js';
import { createWindow, session } from './browser.js';
import { mountDemoControls } from './demo-controls.js';
import { LOOKS } from './data.js';

const app = document.getElementById('app');
const html = document.documentElement;
let setup = null;
let win = null;
let splash = null;
let updating = false;

function announce(text) {
  const el = document.getElementById('announce');
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}

function applyRoot(state) {
  html.dataset.scheme = resolvedScheme(state);
  html.dataset.reduceMotion = state.demo.reduceMotion ? 'on' : 'off';
  html.dataset.phase = state.phase;
  html.dataset.tabs = state.tabs;
  html.dataset.side = state.side;
  const look = LOOKS[state.look] ?? LOOKS.coast;
  html.style.setProperty('--look-air', look[resolvedScheme(state)].air);
  html.style.setProperty('--look-seed', look.seed);
}

// The last press, so a reveal starts under the finger or pointer that made it.
let press = null;
addEventListener('pointerdown', (event) => { press = { x: event.clientX, y: event.clientY, at: performance.now() }; }, true);

function originPoint(origin) {
  if (press && performance.now() - press.at < 900) return press;
  if (origin instanceof Element && origin !== document.body && origin.isConnected) {
    const box = origin.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  return { x: innerWidth / 2, y: innerHeight / 2 };
}

// Choreographies that treat the screen as one picture instead of moving parts.
const FLAT = new Set(['reveal', 'power-off', 'power-on']);
let vtSeq = 0;

// Runs a DOM change inside a view transition when motion is allowed. `nav`
// picks the choreography: forward and back between steps, open and close
// between setup and Breezer, reveal for a new look (a circle grows from the
// control you pressed), morph for layout (parts glide on a spring), and
// power-off/power-on around a restart.
// Resolves once the DOM has changed, so callers can move focus afterwards.
export function transition(update, nav = 'none', { origin } = {}) {
  if (updating || prefersReducedMotion() || typeof document.startViewTransition !== 'function') {
    update();
    return Promise.resolve();
  }
  const seq = ++vtSeq;
  let reveal = null;
  if (nav === 'reveal') {
    const { x, y } = originPoint(origin);
    reveal = { x, y, r: Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) };
  }
  html.dataset.nav = nav;
  if (FLAT.has(nav)) html.dataset.vt = 'flat'; else delete html.dataset.vt;
  const vt = document.startViewTransition(() => {
    updating = true;
    try { update(); } finally { updating = false; }
  });
  if (reveal) {
    vt.ready.then(() => {
      html.animate({
        clipPath: [`circle(0px at ${reveal.x}px ${reveal.y}px)`, `circle(${reveal.r}px at ${reveal.x}px ${reveal.y}px)`],
      }, { duration: 760, easing: 'cubic-bezier(.45, 0, .1, 1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
  }
  vt.finished.finally(() => {
    if (seq !== vtSeq) return;
    delete html.dataset.nav;
    delete html.dataset.vt;
  });
  return vt.updateCallbackDone.catch(() => {});
}

// Which choreography a change in Breezer itself should get.
function navFor(state, prev, meta) {
  if (state.look !== prev.look || resolvedScheme(state) !== resolvedScheme(prev)) return 'reveal';
  if (state.tabs !== prev.tabs || state.side !== prev.side || state.address !== prev.address || state.ai.status !== prev.ai.status) return 'morph';
  if (meta.layout || meta.morph) return 'morph';
  return null;
}

// ------------------------------------------------------------------ steps

function go(target, { fromHistory = false } = {}) {
  const state = store.get();
  if (state.phase !== 'setup') return;
  const steps = stepsFor(state);
  const at = steps.indexOf(state.step);
  const to = typeof target === 'number' ? steps[at + target] : target;
  if (!to || !steps.includes(to) || to === state.step) return;
  const index = steps.indexOf(to);
  const dir = index > at ? 'forward' : 'back';
  const furthest = steps.indexOf(state.furthest) < index ? to : state.furthest;
  transition(() => {
    store.set({ step: to, furthest });
    setup?.focusStep(to);
  }, dir);
  if (!fromHistory) pushEntry(`#/setup/${to}`);
  announce(`${LABELS[to]}, step ${index + 1} of ${steps.length}`);
}

function finish() {
  setup?.cancelImport();
  const state = store.get();
  const patch = { phase: 'browser' };
  if (!state.ai.choice) patch.ai = { ...state.ai, choice: 'skip' };
  pushEntry('#/breezer');
  transition(() => store.set(patch, { opened: true }), 'open');
}

// ------------------------------------------------------------------ phases

function showSplash(state) {
  const look = LOOKS[state.look];
  splash = document.createElement('div');
  splash.className = 'restart-splash';
  splash.setAttribute('role', 'status');
  splash.innerHTML = `<img src="art/icon.png" width="72" height="72" alt="">
    <p>Restarting Breezer…</p><span class="demo-tag">Simulated restart</span>`;
  splash.style.setProperty('--splash', look[resolvedScheme(state)].air);
  app.append(splash);
}

function renderPhase(state, prev = {}, meta = {}) {
  setup?.destroy(); setup = null;
  win?.destroy(); win = null;
  splash?.remove(); splash = null;
  if (state.phase === 'setup') {
    setup = mountSetup(app, { go, finish, transition });
    setup.focusStep(state.step);
    document.title = 'Breezer setup demo';
    return;
  }
  if (state.phase === 'restarting') {
    showSplash(state);
    document.title = 'Restarting Breezer';
    return;
  }
  win = createWindow(app, { interactive: true });
  win.update(state);
  document.title = 'Breezer demo';
  if (prev.phase === 'restarting' || meta.restarted) {
    win.toast('Breezer restarted. Your tabs and settings are back.');
  }
  requestAnimationFrame(() => {
    const target = win?.root.querySelector('.nt-input') ?? win?.root.querySelector('[aria-current="page"]');
    target?.focus({ preventScroll: true });
  });
}

store.subscribe((state, prev, meta) => {
  if (meta.reset) {
    replaceEntry('#/setup/look');
    transition(() => { applyRoot(state); renderPhase(state, prev, meta); }, 'close');
    return;
  }
  if (state.phase !== prev.phase) {
    if (meta.setupAgain) pushEntry('#/setup/look');
    if (state.phase === 'restarting') restartPos = pos;
    // History moved during the restart: return to the entry it began on, once.
    if (prev.phase === 'restarting') {
      if (restartPos !== null && pos !== restartPos) history.go(restartPos - pos);
      restartPos = null;
    }
    const nav = state.phase === 'setup' ? 'close'
      : state.phase === 'restarting' ? 'power-off'
      : prev.phase === 'restarting' ? 'power-on' : 'none';
    const swap = () => { applyRoot(state); renderPhase(state, prev, meta); };
    if (updating) swap();
    else transition(swap, nav);
    return;
  }
  if (state.phase !== 'browser' || !win) { applyRoot(state); return; }
  if (meta.aiInstalled) win.toast('Breezer AI is installed. Press ⌘K to open it.');
  if (meta.aiProgress) return;
  const apply = () => { applyRoot(state); win.update(state); };
  const nav = updating ? null : navFor(state, prev, meta);
  if (nav) transition(apply, nav, { origin: document.activeElement });
  else apply();
});

// ------------------------------------------------------------------ history

function fromHash() {
  const match = location.hash.match(/^#\/(setup)\/([a-z]+)$|^#\/(breezer)$/);
  if (!match) return null;
  return match[3] ? { phase: 'browser' } : { phase: 'setup', step: match[2] };
}

// Each entry the demo writes carries its position, so a history step knows
// whether it went back or forward. The newest position is kept for the tab's
// session, so it survives a reload.
const LAST_KEY = 'breezer-setup-demo.last-entry';
let pos = Number.isInteger(history.state?.pos) ? history.state.pos : 0;
let lastPos = pos;
try { lastPos = Math.max(pos, Number(sessionStorage.getItem(LAST_KEY)) || 0); } catch { /* storage blocked */ }
let restartPos = null; // where a restart began; history returns there
function setLast(value) { lastPos = value; try { sessionStorage.setItem(LAST_KEY, String(value)); } catch { /* ignore */ } }
function pushEntry(url) { pos += 1; setLast(pos); history.pushState({ pos }, '', url); }
function replaceEntry(url) { history.replaceState({ pos }, '', url); }

addEventListener('popstate', (event) => {
  const to = Number.isInteger(event.state?.pos) ? event.state.pos : 0;
  const dir = to < pos ? -1 : 1;
  pos = to;
  if (pos > lastPos) setLast(pos);
  const target = fromHash();
  const state = store.get();
  if (!target) return;
  // A restart can't be navigated away from; power-on returns to its entry.
  if (state.phase === 'restarting') return;
  if (target.phase === 'browser') {
    if (state.phase === 'setup') {
      setup?.cancelImport();
      transition(() => store.set({ phase: 'browser', ai: state.ai.choice ? state.ai : { ...state.ai, choice: 'skip' } }), 'open');
    }
    return;
  }
  const steps = stepsFor(state);
  // An entry for a step that no longer applies (Side after choosing top tabs)
  // is passed over in the direction of travel. At either end of the demo's
  // history the address shows a step that applies instead.
  let step = target.step;
  if (!steps.includes(step)) {
    if (dir < 0 ? pos > 0 : pos < lastPos) { history.go(dir); return; }
    step = steps.includes(state.step) ? state.step : steps[0];
    replaceEntry(`#/setup/${step}`);
  }
  if (state.phase === 'browser') {
    transition(() => store.set({ phase: 'setup', step }), 'close');
    return;
  }
  go(step, { fromHistory: true });
});

// ------------------------------------------------------------------ boot

function boot() {
  const state = store.get();
  applyRoot(state);
  const target = fromHash();
  // The address wins on load, so a reload or a shared link lands where it says.
  if (target?.phase === 'setup' && state.phase !== 'restarting') {
    const steps = stepsFor({ ...state });
    const step = steps.includes(target.step) ? target.step : state.step;
    if (state.phase !== 'setup' || state.step !== step) store.set({ phase: 'setup', step });
  } else if (target?.phase === 'browser' && state.phase === 'setup') {
    store.set({ phase: 'browser', ai: state.ai.choice ? state.ai : { ...state.ai, choice: 'skip' } });
  }
  const now = store.get();
  replaceEntry(now.phase === 'setup' ? `#/setup/${now.step}` : '#/breezer');
  renderPhase(now);
  mountDemoControls(document.body, { finish, transition });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    const s = store.get();
    if (s.mode === 'system') transition(() => { applyRoot(s); setup?.preview.update(s); win?.update(s); }, 'reveal');
  });
  // Expose the store for disposable QA scripts. Read-only use is expected.
  globalThis.__breezerDemo = { store, session, runSetupAgain };
}

boot();
