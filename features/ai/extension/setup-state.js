// First-run setup progress, shared by the background page and first-run.html.
// It records only which step was reached and whether setup finished; the choices
// themselves live in their usual places (native appearance, breezerProfile, Keychain).
export const SETUP_KEY = 'breezer.setup.v1';
export const SETUP_PATH = 'first-run.html';
export const STEPS = Object.freeze(['welcome', 'look', 'tabs', 'privacy', 'import', 'ai', 'account', 'ready']);

// A step saved by an earlier version's guide starts the new one from the top.
export function normalizeSetup(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    step: STEPS.includes(value.step) ? value.step : 'welcome',
    completed: value.completed === true,
    skipped: value.completed === true && value.skipped === true,
  };
}

// Saves setup progress one write at a time across tabs, re-reading the record
// first so a stale tab never moves a finished setup back to an earlier step.
// Resolves to the record now saved; `extra` values are written alongside.
export function saveSetup(local, next, extra = {}, locks = globalThis.navigator?.locks) {
  const run = async () => {
    const current = normalizeSetup((await local.get(SETUP_KEY))[SETUP_KEY]);
    if (current.completed && next.completed !== true) return current;
    await local.set({ ...extra, [SETUP_KEY]: next });
    return normalizeSetup(next);
  };
  return typeof locks?.request === 'function' ? locks.request(SETUP_KEY, run) : run();
}
