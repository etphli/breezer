import { localStorageChanges } from './storage-events.js';
// The native bridge exchanges workspace metadata only. Passwords and vault keys
// never pass through this worker, extension messages, AI prompts or storage.
import { APPEARANCE_REV_KEY, LOCK_NAME, STORE_KEY, DEFAULT_APPEARANCE, defaultStore, WorkspaceStore, normalizeAppearance } from './workspace-store.js';
import { emptySyncModel, projectWorkspace, recordWorkspaceChanges, mergeSyncModels, materializeWorkspace, serializeSyncModel, validateSyncModel, syncModelValues, recoveredSpace, wellFormedSyncModel } from './workspace-sync-model.js';
import { SYNC_LOCAL_KEY } from './workspace-recovery.js';

export { SYNC_LOCAL_KEY };
export const SYNC_STATE_KEY = 'workspace.sync.state.v1';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Chrome storage may reorder object keys. Projected fields are scalar values,
// with each item's position stored explicitly in its index field.
function sameProjection(projected, saved) {
  const keys = Object.keys(projected);
  return keys.length === Object.keys(saved).length && keys.every(key => {
    if (!Object.hasOwn(saved, key)) return false;
    const record = saved[key];
    if (!record || typeof record !== 'object') return false;
    const fields = Object.keys(projected[key]);
    return fields.length === Object.keys(record).length && fields.every(field => Object.hasOwn(record, field) && record[field] === projected[key][field]);
  });
}

function decode(value) {
  if (value === '') return emptySyncModel();
  return validateSyncModel(JSON.parse(value));
}

export class WorkspaceSync {
  constructor({ storage, locks, bridge, makeClientId = () => crypto.randomUUID().replaceAll('-', '') }) {
    this.storage = storage;
    this.locks = locks;
    this.bridge = bridge;
    this.makeClientId = makeClientId;
  }

  async state(value) {
    try {
      const previous = await this.storage.local.get(SYNC_STATE_KEY);
      if (!same(previous[SYNC_STATE_KEY], value)) await this.storage.local.set({ [SYNC_STATE_KEY]: value });
    } catch { /* Return the failure even if local storage cannot persist status. */ }
    return value;
  }

  async cycle() {
    try {
      return await this.locks.request(LOCK_NAME, () => this.reconcile());
    } catch (error) {
      // The error state contains no native payloads, recovery keys or model data.
      return this.state({ phase: 'error', message: error instanceof SyntaxError ? 'Invalid remote workspace data. Local data is preserved.' : error.message || 'Workspace sync failed. Local data is preserved.' });
    }
  }

  async repair({ removeSpace, moveFavorite }) {
    await this.locks.request(LOCK_NAME, async () => {
      const saved = await this.storage.local.get(SYNC_LOCAL_KEY);
      const local = saved[SYNC_LOCAL_KEY];
      if (!local || local.version !== 1) throw new Error('No local workspace recovery data is available.');
      const before = syncModelValues(local.model);
      const after = structuredClone(before);
      const spaces = Object.keys(after).filter(key => key.startsWith('space/') && after[key].alive === true)
        .sort((a, b) => (after[a].index || 0) - (after[b].index || 0) || (a < b ? -1 : a > b ? 1 : 0));
      if (removeSpace) {
        const key = `space/${removeSpace}`;
        if (!spaces.includes(key) || spaces.length < 2) throw new Error('Keep at least one synced space.');
        delete after[key];
      } else if (moveFavorite) {
        const key = `entry/${moveFavorite}`;
        if (after[key]?.parent !== 'favorites') throw new Error('That synced favorite no longer exists.');
        if (!spaces.length) {
          const recovered = recoveredSpace(local.model);
          const parent = `space/${recovered.id}`;
          after[parent] = { alive: true, name: recovered.name, tone: recovered.tone, index: 0 };
          spaces.push(parent);
        }
        after[key].parent = spaces[0];
      } else throw new Error('Choose a synced space or favorite to recover.');
      local.model = recordWorkspaceChanges(local.model, before, after, local.clientId);
      await this.storage.local.set({ [SYNC_LOCAL_KEY]: local });
    });
    return this.cycle();
  }

  async reconcile() {
    let remote = await this.bridge.read();
    const nativeHealth = remote.nativeError ? { nativeError: true, nativeMessage: remote.nativeMessage || 'Native sync needs attention. Open native setup.' } : {};
    if (!remote.configured) return this.state({ phase: 'disabled', ...nativeHealth });
    if (!remote.workspaceEnabled) return this.state({ phase: 'workspaceOff', ...nativeHealth });
    // Until the vault's preference has downloaded, the model reads as empty.
    // Joining then would seed this profile's defaults against nothing.
    if (remote.workspaceReady === false) return this.state({ phase: 'downloading', ...nativeHealth });
    if (typeof remote.providerId !== 'string' || !remote.providerId || typeof remote.vaultId !== 'string' || !remote.vaultId || typeof remote.model !== 'string') throw new Error('Native workspace sync state is invalid.');
    const values = await this.storage.local.get([STORE_KEY, SYNC_LOCAL_KEY]);
    const store = await WorkspaceStore.recovery.read(this.storage.local, values[STORE_KEY], values);
    const appearance = normalizeAppearance(await this.bridge.getAppearance());
    const current = projectWorkspace(store, appearance);
    let local = values[SYNC_LOCAL_KEY];
    // Treat captured recovery data as a read-only snapshot. Replace the
    // envelope on change so captures never need to serialize the whole model.
    let persistedLocal = local;
    const capture = async (writes = {}) => {
      if (local !== persistedLocal) writes[SYNC_LOCAL_KEY] = local;
      if (Object.keys(writes).length) {
        await this.storage.local.set(writes);
        persistedLocal = local;
      }
    };
    const defaults = projectWorkspace(defaultStore(), DEFAULT_APPEARANCE);
    if (!local || local.providerId !== remote.providerId || local.vaultId !== remote.vaultId) {
      // Joining another vault intentionally merges this profile's current saved
      // workspace, but never carries the previous vault's deletion records.
      // Existing remote values win over untouched first-run defaults. Saved
      // local customizations still become edits and merge by persistent ID.
      const model = decode(remote.model);
      // A vault that already has data may have deleted the first-run space
      // before this profile joined. An untouched default record absent from
      // it is not published; one holding local pins is a real local edit.
      // The skipped keys stay with the join until its first cycle completes,
      // so a failed exchange cannot later publish them as new records.
      const skip = Object.keys(model.records).length ? Object.keys(defaults).filter(key => /^(space|folder|entry)\//.test(key) && !(key in model.records)) : [];
      const baseline = Object.fromEntries(Object.entries(defaults).filter(([key]) => key in current && !skip.includes(key)));
      local = { version: 1, providerId: remote.providerId, vaultId: remote.vaultId, clientId: this.makeClientId(), model, baseline, ...(skip.length ? { skip } : {}) };
    }
    if (local.version !== 1 || !local.baseline || typeof local.baseline !== 'object') throw new Error('Local sync recovery data is invalid. Local data is preserved.');
    const healed = wellFormedSyncModel(local.model);
    // An untouched skipped default is left out; one that was edited or holds
    // local pins is a real local change and is published.
    const recorded = Array.isArray(local.skip) ? Object.fromEntries(Object.entries(current).filter(([key, value]) => !(local.skip.includes(key) &&
      !(key in healed.records) && same(value, defaults[key]) && !Object.values(current).some(other => other.parent === key)))) : current;
    const updated = recordWorkspaceChanges(healed, local.baseline, recorded, local.clientId, { reuseUnchanged: true });
    if (updated !== local.model || !sameProjection(recorded, local.baseline)) local = { ...local, model: updated, baseline: recorded };
    // Capture before attempting transport. A crash, disconnect or provider
    // failure cannot erase edits that have not reached the remote preference.
    await capture();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const merged = mergeSyncModels(local.model, decode(remote.model), { reuseUnchanged: true });
      if (merged !== local.model) local = { ...local, model: merged };
      await capture();
      const applied = materializeWorkspace(local.model, store);
      const model = serializeSyncModel(local.model);
      if (model !== remote.model) {
        const result = await this.bridge.exchange({ providerId: local.providerId, vaultId: local.vaultId, expectedModel: remote.model, model });
        if (!result.configured || !result.workspaceEnabled || result.workspaceReady === false || result.providerId !== local.providerId || result.vaultId !== local.vaultId) throw new Error('Sync was disconnected or changed vaults. Local data is preserved.');
        if (result.model !== model) {
          remote = result;
          continue;
        }
      }
      const patch = Object.fromEntries(Object.entries(applied.appearance).filter(([field, value]) => appearance[field] !== value));
      // The baseline is what this cycle read plus what it applied. Native's
      // returned state can include user changes made since the read; those are
      // left out so the next cycle records them instead of reverting them.
      let applyAppearance = {};
      let appearanceChanged = false;
      let appearanceError;
      if (Object.keys(patch).length) {
        try {
          // A field the person changed since this cycle's read keeps their value;
          // the next cycle records it as an edit.
          const fresh = normalizeAppearance(await this.bridge.getAppearance());
          const pending = Object.fromEntries(Object.entries(patch).filter(([field]) => same(fresh[field], appearance[field])));
          if (Object.keys(pending).length) appearanceChanged = !same(normalizeAppearance(await this.bridge.setAppearance(pending)), fresh);
          applyAppearance = pending;
        } catch (error) { appearanceError = error.message || 'Native appearance settings could not be changed.'; }
      }
      const changed = !same(projectWorkspace(store), projectWorkspace(applied.store));
      applied.store.rev = store.rev + (changed ? 1 : 0);
      const baseline = projectWorkspace(applied.store, { ...appearance, ...applyAppearance });
      if (Object.hasOwn(local, 'skip') || !sameProjection(baseline, local.baseline)) {
        local = { ...local, baseline };
        delete local.skip;
      }
      const writes = {};
      if (changed) writes[STORE_KEY] = applied.store;
      // Announce only a real change: this worker also listens for the
      // revision, so a refused change would otherwise schedule endless cycles.
      if (appearanceChanged) writes[APPEARANCE_REV_KEY] = Date.now();
      await capture(writes);
      if (changed && values[STORE_KEY] === undefined && store.rev === 0) {
        await WorkspaceStore.recovery.backup(this.storage.local, applied.store, { firstSave: true });
      }
      if (appearanceError) return this.state({ phase: 'appearanceBlocked', message: `Saved spaces were updated locally. Appearance remains unchanged: ${appearanceError}`, ...nativeHealth });
      return this.state({ phase: 'reconciled', vaultId: local.vaultId, ...nativeHealth });
    }
    throw new Error('Workspace changed repeatedly during sync. Local data is preserved; retry shortly.');
  }
}

export function workspaceSyncForApi(api) {
  const native = api.breezerPrivate;
  if (typeof native?.readWorkspaceSync !== 'function' || typeof native?.exchangeWorkspaceSync !== 'function' || !globalThis.navigator?.locks) return null;
  const invoke = (method, args = []) => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true; clearTimeout(timeout);
      error ? reject(new Error(error.message || String(error))) : resolve(value);
    };
    const timeout = setTimeout(() => finish(null, new Error('Native workspace sync did not respond. Local data is preserved.')), 5000);
    try {
      const promise = native[method](...args, value => finish(value, api.runtime?.lastError));
      if (promise?.then) promise.then(value => finish(value), error => finish(null, error));
    } catch (error) { finish(null, error); }
  });
  return new WorkspaceSync({ storage: api.storage, locks: navigator.locks, bridge: {
    read: () => invoke('readWorkspaceSync'),
    exchange: request => invoke('exchangeWorkspaceSync', [request]),
    getAppearance: () => invoke('getAppearance'),
    setAppearance: patch => invoke('setAppearance', [patch]),
  } });
}

export function installWorkspaceSync(api) {
  const sync = workspaceSyncForApi(api);
  if (!sync) return { dispose() {} };
  const native = api.breezerPrivate;
  let disposed = false, running = false, dirty = false, timer;
  const drain = async () => {
    if (running || disposed) return;
    running = true;
    try { while (dirty && !disposed) {
      dirty = false;
      const result = await sync.cycle();
      if (disposed) break;
      if (result.phase === 'disabled') await api.alarms?.clear(alarmName);
      else {
        await api.alarms?.create(alarmName, { periodInMinutes: 0.5 });
        if (disposed) await api.alarms?.clear(alarmName);
      }
    } }
    finally { running = false; }
  };
  const schedule = () => {
    if (disposed) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => { void drain(); }, 250);
  };
  const changed = (changes) => {
    if (changes[STORE_KEY] || changes[APPEARANCE_REV_KEY]) schedule();
  };
  const alarmName = 'breezer.workspace.sync';
  const alarm = value => { if (value.name === alarmName) schedule(); };
  const storageChanges = localStorageChanges(api);
  storageChanges.addListener(changed);
  api.alarms?.onAlarm?.addListener(alarm);
  native.onSyncStateChanged?.addListener(schedule);
  schedule();
  return { dispose() {
    disposed = true; clearTimeout(timer);
    storageChanges.removeListener(changed);
    api.alarms?.onAlarm?.removeListener(alarm);
    native.onSyncStateChanged?.removeListener(schedule);
    void api.alarms?.clear(alarmName);
  } };
}
