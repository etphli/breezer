import { localStorageChanges } from './storage-events.js';

export const EXPERIMENTS_KEY = 'breezerExperiments';
// Version 2 stores only the choices a person made, so later default changes reach
// everyone who has not chosen. Version 1 records held every field and are kept as saved.
export const EXPERIMENTS_VERSION = 2;
const FLAGS = ['glass', 'sidebarSearch', 'newTabComposer', 'newTabRecentChats', 'newTabShortcuts', 'spaceDock', 'newTabClock', 'tabContainers'];

export const PERSONALITIES = Object.freeze({
  off: { label: 'Standard', description: 'Breezer AI answers in its usual style.', instruction: '' },
  concise: {
    label: 'Brief',
    description: 'Short answers that lead with the result. A crisp slate look with squared edges.',
    seed: '#4b5d73',
    instruction: 'Keep replies short. Lead with the answer, use at most a few sentences or a short list, and skip preamble.',
  },
  warm: {
    label: 'Warm',
    description: 'Friendly and encouraging, still to the point. A honey-toned look with soft, round shapes.',
    seed: '#a8741a',
    instruction: 'Use a warm, encouraging and conversational tone while staying accurate and to the point.',
  },
  tutor: {
    label: 'Tutor',
    description: 'Explains steps and checks understanding. A deep green notebook look with ruled lines.',
    seed: '#2d6b5a',
    instruction: 'Teach rather than just answer: explain the reasoning step by step in plain language and suggest one way to check understanding.',
  },
  direct: {
    label: 'Direct',
    description: 'Plain, candid answers with clear recommendations. A bold cobalt look with hard edges.',
    seed: '#2f50c4',
    instruction: 'Be direct and candid. Give a clear recommendation, state trade-offs plainly and avoid hedging.',
  },
});

export const DEFAULT_EXPERIMENTS = Object.freeze({
  version: EXPERIMENTS_VERSION,
  glass: true,
  sidebarSearch: true,
  newTabComposer: true,
  newTabRecentChats: true,
  newTabShortcuts: true,
  spaceDock: true,
  // Still an experiment, so it starts off.
  newTabClock: false,
  // Most people never need separate logins, so the sidebar leaves this out.
  tabContainers: false,
  glassOpacity: 67,
  personality: 'off',
});

const validOpacity = value => Number.isInteger(value) && value >= 0 && value <= 100;

export function normalizeExperiments(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const value = { ...DEFAULT_EXPERIMENTS };
  for (const flag of FLAGS) {
    if (typeof source[flag] === 'boolean') value[flag] = source[flag];
  }
  if (validOpacity(source.glassOpacity)) value.glassOpacity = source.glassOpacity;
  value.personality = Object.hasOwn(PERSONALITIES, source.personality) ? source.personality : 'off';
  return value;
}

export function validateExperimentsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Experiment changes must be an object.');
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (FLAGS.includes(key)) {
      if (typeof value !== 'boolean') throw new Error(`${key} must be on or off.`);
      clean[key] = value;
    } else if (key === 'glassOpacity') {
      if (!validOpacity(value)) throw new Error('Choose a glass opacity between 0 and 100.');
      clean[key] = value;
    } else if (key === 'personality') {
      if (!Object.hasOwn(PERSONALITIES, value)) throw new Error('Choose a listed personality.');
      clean[key] = value;
    } else {
      throw new Error(`Unknown experiment: ${key}`);
    }
  }
  return clean;
}

// Only the valid choices actually stored, without defaults filled in.
export function savedExperimentChoices(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const saved = {};
  for (const flag of FLAGS) if (typeof source[flag] === 'boolean') saved[flag] = source[flag];
  if (validOpacity(source.glassOpacity)) saved.glassOpacity = source.glassOpacity;
  if (Object.hasOwn(PERSONALITIES, source.personality)) saved.personality = source.personality;
  return saved;
}

export async function readExperiments(api = globalThis.chrome) {
  try {
    const values = await api?.storage?.local?.get?.(EXPERIMENTS_KEY);
    return normalizeExperiments(values?.[EXPERIMENTS_KEY]);
  } catch {
    return normalizeExperiments(null);
  }
}

// Writes are merged with the latest stored record so two pages can change different flags.
export async function writeExperiments(api, patch, beforeSave) {
  const clean = validateExperimentsPatch(patch);
  const write = async () => {
    const stored = (await api.storage.local.get(EXPERIMENTS_KEY))?.[EXPERIMENTS_KEY];
    await beforeSave?.();
    const record = { ...savedExperimentChoices(stored), ...clean, version: EXPERIMENTS_VERSION };
    await api.storage.local.set({ [EXPERIMENTS_KEY]: record });
    return normalizeExperiments(record);
  };
  return withExperimentLock(write);
}

export function withExperimentLock(write) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(EXPERIMENTS_KEY, write) : write();
}

// Calls onChange(next, previous) whenever another page changes the record. Returns a stop function.
export function watchExperiments(api, onChange) {
  const events = localStorageChanges(api);
  if (!events) return () => {};
  const listener = (changes) => {
    const change = changes?.[EXPERIMENTS_KEY];
    if (change) onChange(normalizeExperiments(change.newValue), normalizeExperiments(change.oldValue));
  };
  events.addListener(listener);
  return () => events.removeListener(listener);
}
