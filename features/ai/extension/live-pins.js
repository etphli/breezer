import { findNode, SESSION_KEY } from './workspace-store.js';

// A persisted session can outlive Chromium's tab IDs. Never restore a binding
// by URL here, even if a tab happens to be at the pin's saved address.
async function bindings(api, workspace, entryId) {
  const { store, members } = await workspace.read();
  const session = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY];
  if (!session || session !== members.session || findNode(store, entryId)?.node.kind !== 'entry') return null;
  return {
    session,
    ambiguous: Object.values(members.tabs).filter(r => r.k === session && r.e === entryId).length > 1,
    has(id) {
      const record = members.tabs[id];
      return record?.k === session && record.e === entryId;
    },
  };
}

async function findRemote(api, windowId, links) {
  // Enumerate window metadata first so private tabs are never queried.
  const windows = await api.windows.getAll({ windowTypes: ['normal'] });
  const regular = windows.filter(w => w.type === 'normal' && w.incognito === false);
  if (!regular.some(w => w.id === windowId)) return;
  for (const w of regular) {
    if (w.id === windowId) continue;
    const tabs = await api.tabs.query({ windowId: w.id, pinned: true }).catch(() => []);
    const match = tabs.find(t => t.windowId === w.id && t.incognito === false && t.pinned && links.has(t.id));
    if (match) return match;
  }
}

export function livePinActions({ entry, tab, state, api, workspace, showToast }) {
  if (tab || api.extension?.inIncognitoContext || state.tabs?.values().next().value?.incognito) return [];
  if (!api.windows?.getAll || !api.windows.update) return [];
  const { windowId } = state;
  const changed = () => showToast('The live pin changed. Try again.');
  const action = move => ({
    label: move ? 'Move live pin here' : 'Find in another window',
    icon: 'window',
    async run() {
      try {
        const links = await bindings(api, workspace, entry.id);
        if (move && links?.ambiguous) return showToast('This pin has multiple open copies. Close the extras before moving it.');
        const target = links && await findRemote(api, windowId, links);
        if (!target) return showToast('This pin isn’t open in another window.');
        const destination = move ? windowId : target.windowId;
        const inWindow = (t, id) => t?.id === target.id && t.windowId === id && t.incognito === false;
        const valid = t => inWindow(t, destination) && t.pinned;
        const stillLinked = async () => {
          const fresh = await bindings(api, workspace, entry.id);
          return fresh?.session === links.session && fresh.has(target.id) && (!move || !fresh.ambiguous);
        };
        if (move) {
          const source = await api.tabs.query({ windowId: target.windowId });
          if (!source.some(t => t.windowId === target.windowId && t.id !== target.id && t.incognito === false)) {
            return showToast('Moving this pin would close its window.');
          }
        }
        if (!await stillLinked()) return changed();
        const live = await api.tabs.get(target.id);
        if (!inWindow(live, target.windowId) || !live.pinned) return changed();
        if (move) {
          if (live.discarded || live.groupId >= 0 || live.splitViewId >= 0
              || Object.values(state.records || {}).some(record => record.e === entry.id)) return changed();
          // Keep the original WebContents. The sidebars' detach/attach handlers
          // hand off membership by tab ID, including any pending sender write.
          const moved = await api.tabs.move(target.id, { windowId, index: 0 });
          if (!inWindow(moved, destination) || !await stillLinked()) return changed();
          const attached = await api.tabs.get(target.id);
          if (!inWindow(attached, destination)) return changed();
          // Chrome can clear the native pin as it detaches the tab.
          if (!attached.pinned && !valid(await api.tabs.update(target.id, { pinned: true }))) return changed();
        }
        const active = await api.tabs.update(target.id, { active: true });
        if (!valid(active) || !active.active || !await stillLinked()) return changed();
        const current = await api.tabs.get(target.id);
        if (!valid(current) || !current.active) return changed();

        // Reuse the audio jump receiver. It verifies the active tab and reveals
        // its space even if activation fired no event or the sidebar boots later.
        await api.storage.session.set({ [`workspace.audio-jump.${destination}`]: target.id }).catch(() => {});
        void api.runtime?.sendMessage?.({ type: 'breezer.workspace.reveal-audio-tab', windowId: destination }).catch(() => {});
        await api.windows.update(destination, { focused: true });
      } catch {
        changed();
      }
    },
  });
  return api.tabs.move ? [action(false), action(true)] : [action(false)];
}
