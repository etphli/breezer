// Demo state: one plain object, saved to this browser's localStorage so a reload
// or a simulated restart keeps every choice. Nothing here talks to Breezer, the
// network or the real browser profile.

const KEY = 'breezer-setup-demo.v1';

export const STEP_IDS = Object.freeze(['look', 'tabs', 'side', 'import', 'ai', 'name', 'ready']);

export function defaults() {
  return {
    v: 1,
    // setup → browser; "restarting" shows the simulated relaunch.
    phase: 'setup',
    step: 'look',
    furthest: 'look', // the latest step reached, so the rail can jump forward again
    look: 'coast',
    mode: 'system',
    tabs: 'sidebar',
    side: 'left',
    // With sidebar tabs, address search can stay at the top or move into the
    // sidebar (production: "Address search in the sidebar").
    address: 'top',
    importFrom: null, // 'chrome' | 'safari' | 'firefox' | 'none'
    importItems: { bookmarks: true, history: true },
    imported: null, // { from, bookmarks, history } once the simulated import ran
    ai: { choice: null, status: 'none', progress: 0, stage: '', name: '' },
    experiments: { organato: false, clock: true },
    // Per-device browser preferences. floatingBar matches "Floating bar for
    // New Tab" on the floating-bar branch: off by default.
    prefs: { floatingBar: false },
    demo: { reduceMotion: false, controlsOpen: false },
    session: null, // browser.js owns its shape
  };
}

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && raw.v === 1) {
      const base = defaults();
      const state = { ...base, ...raw, ai: { ...base.ai, ...raw.ai }, experiments: { ...base.experiments, ...raw.experiments }, prefs: { ...base.prefs, ...raw.prefs }, demo: { ...base.demo, ...raw.demo } };
      // A reload never resumes a fake download halfway: it restarts from zero.
      if (state.ai.status === 'installing') state.ai = { ...state.ai, progress: 0 };
      if (state.phase === 'restarting') state.phase = 'browser';
      return state;
    }
  } catch { /* private window or blocked storage: start fresh */ }
  return defaults();
}

function createStore(initial) {
  let state = initial;
  const listeners = new Set();
  let saveTimer = 0;
  const write = () => {
    saveTimer = 0;
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  };
  // Throttled, not debounced: a steady stream of progress ticks must not keep
  // postponing the save. Leaving the page writes whatever is pending.
  const save = () => { if (!saveTimer) saveTimer = setTimeout(write, 120); };
  addEventListener('pagehide', () => { if (saveTimer) { clearTimeout(saveTimer); write(); } });
  return {
    get: () => state,
    // set({ look: 'night' }) or set(s => ({ ai: { ...s.ai, name } })). Shallow merge.
    set(patch, meta = {}) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (!next) return;
      const prev = state;
      state = { ...state, ...next };
      save();
      for (const fn of listeners) fn(state, prev, meta);
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    reset() {
      clearInterval(installTimer);
      try { localStorage.removeItem(KEY); } catch { /* ignore */ }
      const prev = state;
      state = defaults();
      for (const fn of listeners) fn(state, prev, { reset: true });
    },
  };
}

export const store = createStore(load());

// The steps a person sees right now: Side only appears with the sidebar, and
// Name only when Breezer AI is being installed.
export function visibleSteps(state = store.get()) {
  return STEP_IDS.filter(id => (id !== 'side' || state.tabs === 'sidebar') && (id !== 'name' || state.ai.choice === 'install'));
}

export function prefersReducedMotion(state = store.get()) {
  return state.demo.reduceMotion || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function resolvedScheme(state = store.get()) {
  if (state.mode === 'light' || state.mode === 'dark') return state.mode;
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// ------------------------------------------------------------------ Breezer AI
// A simulated install. It only moves a progress number. The real component is a
// small verified pack inside Breezer (assistant-component.js on the optional-AI
// branch); the demo never calls it, and nothing is downloaded.

const STAGES = [
  [0, 'Verifying the package'],
  [0.5, 'Installing the local tools'],
  [0.88, 'Finishing up'],
];
let installTimer = 0;

export function startAiInstall() {
  const { ai } = store.get();
  if (ai.status === 'installed') return;
  clearInterval(installTimer);
  const total = 4200;
  const started = performance.now() - ai.progress * total;
  store.set(s => ({ ai: { ...s.ai, choice: 'install', status: 'installing', stage: STAGES[0][1] } }));
  installTimer = setInterval(() => {
    const progress = Math.min(1, (performance.now() - started) / total);
    const stage = [...STAGES].reverse().find(([at]) => progress >= at)[1];
    if (progress >= 1) {
      clearInterval(installTimer);
      store.set(s => ({ ai: { ...s.ai, status: 'installed', progress: 1, stage: 'Installed' } }), { aiInstalled: true });
      return;
    }
    store.set(s => ({ ai: { ...s.ai, progress, stage } }), { aiProgress: true });
  }, 100);
}

export function cancelAiInstall({ choice = 'skip' } = {}) {
  clearInterval(installTimer);
  store.set(s => ({ ai: { ...s.ai, choice, status: 'none', progress: 0, stage: '' } }));
}

export function uninstallAi() {
  clearInterval(installTimer);
  store.set(s => ({ ai: { ...s.ai, choice: 'skip', status: 'none', progress: 0, stage: '' } }));
}

// Resume an install that a reload interrupted.
if (store.get().ai.status === 'installing') startAiInstall();

// ------------------------------------------------------------------ restart

const RESTART_MS = 1500;
export function restartBreezer() {
  if (store.get().phase !== 'browser') return;
  store.set({ phase: 'restarting' }, { restart: true });
  setTimeout(() => store.set({ phase: 'browser' }, { restarted: true }), prefersReducedMotion() ? 600 : RESTART_MS);
}

export function runSetupAgain() {
  store.set({ phase: 'setup', step: 'look', furthest: 'ready' }, { setupAgain: true });
}
