// Call under the same workspace lock as the primary read/write. Only the
// saved workspace participates. Membership, live tabs and session data do not.
import { projectWorkspace } from './workspace-sync-model.js';

export const SYNC_LOCAL_KEY = 'workspace.sync.local.v1';
export const DAILY_KEY = 'workspace.daily.v1';
export const DAMAGED_KEY = 'workspace.damaged.v1';
const MAX_BYTES = 1024 * 1024;
const DAY = 86_400_000;
const encoder = new TextEncoder();

// Normalization tolerates old preferences and cosmetic fields. It can also
// silently drop pins, invent IDs or replace an unreadable store with Personal.
// Check identities, order and URLs before trusting that projection.
export function intact(raw, store) {
  const matches = (items, clean, check) => Array.isArray(items) && items.length === clean.length &&
    items.every((item, i) => item?.id === clean[i].id && check(item, clean[i]));
  const entry = (item, clean) => (!item.kind || item.kind === 'entry') &&
    item.url === clean.url && URL.canParse(item.url) && !item.incognito;
  const pin = (item, clean) => clean.kind === 'folder'
    ? item.kind === 'folder' && !item.incognito && matches(item.children, clean.children, entry)
    : entry(item, clean);
  // Early unrevisioned workspaces could omit favorites. A missing list
  // on a revisioned record would silently erase saved entries.
  const legacy = raw?.rev === undefined;
  return raw?.version === 1 && !raw.incognito &&
    (legacy || (Number.isSafeInteger(raw.rev) && raw.rev >= 0 && raw.rev < Number.MAX_SAFE_INTEGER - 1)) &&
    matches(raw.spaces, store.spaces, (space, clean) => !space.incognito && matches(space.pinned, clean.pinned, pin)) &&
    matches(legacy && raw.favorites === undefined ? [] : raw.favorites, store.favorites, entry);
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Restores and first-run defaults are not user edits. Keep the vault's
// existing records and compare subsequent edits to what the user actually saw.
function rebaseSync(sync, store) {
  if (sync?.version !== 1 || !sync.baseline || typeof sync.baseline !== 'object') return;
  const appearance = Object.entries(sync.baseline).filter(([name]) => name.startsWith('appearance/'));
  const baseline = { ...projectWorkspace(store), ...Object.fromEntries(appearance) };
  if (JSON.stringify(sync.baseline) === JSON.stringify(baseline)) return false;
  sync.baseline = baseline;
  return true;
}

export function createWorkspaceRecovery(key, normalize, now = Date.now) {
  const checked = new WeakMap();

  async function decode(snapshot, day) {
    if (snapshot?.version !== 1 || !Number.isSafeInteger(snapshot.day) || snapshot.day < 0 ||
        snapshot.day > day || typeof snapshot.payload !== 'string' || snapshot.payload.length > MAX_BYTES) return;
    const bytes = encoder.encode(snapshot.payload);
    if (bytes.length > MAX_BYTES || await digest(bytes) !== snapshot.sha256) return;
    let raw;
    try { raw = JSON.parse(snapshot.payload); } catch { return; }
    const store = normalize(raw);
    if (intact(raw, store) && JSON.stringify(store) === snapshot.payload) return store;
  }

  function fallback(snapshot, today) {
    if (snapshot?.version === 1 && Number.isSafeInteger(snapshot.day) &&
        snapshot.day <= today && snapshot.previous?.day < snapshot.day) return snapshot.previous;
  }

  // A backup is optional. Quota errors must never reject an otherwise
  // successful edit. Recheck the shared slot when another window starts.
  async function backup(local, raw, { firstSave = false, normalized } = {}) {
    const day = Math.floor(now() / DAY);
    if (checked.get(local) === day || globalThis.chrome?.extension?.inIncognitoContext) return;
    try {
      const store = normalized ?? normalize(raw);
      if (!normalized && !intact(raw, store)) return;
      // A first save immediately follows a locked check for a missing snapshot.
      const previous = firstSave ? undefined : (await local.get([DAILY_KEY]))[DAILY_KEY];
      const valid = await decode(previous, day);
      if (previous?.day !== day || !valid) {
        const payload = JSON.stringify(store);
        const bytes = encoder.encode(payload);
        if (bytes.length > MAX_BYTES) return;
        const snapshot = { version: 1, day, payload, sha256: await digest(bytes) };
        const older = valid ? previous : fallback(previous, day);
        if (older && older.day < day && (valid || await decode(older, day))) {
          // Copy verified fields only. Never chain snapshots or retain extra data.
          const { version, day, payload, sha256 } = older;
          snapshot.previous = { version, day, payload, sha256 };
        }
        await local.set({ [DAILY_KEY]: snapshot });
      }
      checked.set(local, day);
    } catch { /* Retry on the next access. */ }
  }

  async function read(local, raw, syncValues) {
    const store = normalize(raw);
    if (globalThis.chrome?.extension?.inIncognitoContext) return store;
    if (intact(raw, store)) {
      await backup(local, raw, { normalized: store });
      return store;
    }
    if (Number.isInteger(raw?.version) && raw.version > 1) {
      throw new Error('This workspace requires a newer browser. Saved data was left untouched.');
    }
    // Read-only consumers cannot perform a restore on an empty profile.
    if (raw === undefined && typeof local.set !== 'function') return store;
    const saved = await local.get(syncValues ? [DAILY_KEY] : [DAILY_KEY, SYNC_LOCAL_KEY]);
    const snapshot = saved[DAILY_KEY];
    const sync = (syncValues ?? saved)[SYNC_LOCAL_KEY];
    if (raw === undefined && snapshot === undefined) {
      // A sync cycle may still have a model even when both local copies
      // vanished. Let that cycle materialize it instead of deleting its pins.
      checked.delete(local);
      if (rebaseSync(sync, store) && !syncValues) await local.set({ [SYNC_LOCAL_KEY]: sync });
      return store;
    }
    const today = Math.floor(now() / DAY);
    const recovered = await decode(snapshot, today) ?? await decode(fallback(snapshot, today), today);
    // An unrecognized record containing private/session data stays in place.
    const original = JSON.stringify(raw, (field, value) => {
      if ((field === 'incognito' && value) || ['members', 'tabs', 'history'].includes(field)) {
        throw new Error('Unexpected browsing data in workspace. Saved data was left untouched.');
      }
      return value;
    });
    if (!recovered || encoder.encode(original).length > MAX_BYTES) {
      throw new Error('Could not safely recover the workspace. Saved data was left untouched.');
    }
    // Preserve first, even if a subsequent write fails. One bounded slot
    // holds the last damaged original, separate from the daily snapshot.
    if (raw !== undefined) await local.set({ [DAMAGED_KEY]: raw });
    recovered.rev = Math.max(recovered.rev, Number.isSafeInteger(raw?.rev) && raw.rev < Number.MAX_SAFE_INTEGER - 2 ? raw.rev : 0) + 1;
    // The snapshot predates some synced edits. Rebase only the saved fields
    // so a later sync cannot publish their absence as intentional deletions.
    const writes = { [key]: recovered };
    if (rebaseSync(sync, recovered)) writes[SYNC_LOCAL_KEY] = sync;
    await local.set(writes);
    if (snapshot.day === Math.floor(now() / DAY)) checked.set(local, snapshot.day);
    return recovered;
  }

  return { read, backup };
}
