import { webUrl } from './command-bar-model.js';

const key = 'workspace.splitPairs.v1';
const validName = name => typeof name === 'string' && name.trim() && name.length <= 60;
const safePage = url => typeof url === 'string' && url.length <= 8192 && webUrl(url) === url;

export function activePair(tabs, windowId) {
  const active = tabs.find(tab => tab.windowId === windowId && tab.active);
  if (!Number.isInteger(active?.splitViewId) || active.splitViewId < 0) return null;
  const panes = tabs.filter(tab => tab.windowId === windowId && tab.splitViewId === active.splitViewId);
  if (panes.length !== 2 || panes.some(tab => tab.incognito !== false || tab.pendingUrl || !safePage(tab.url))) return null;
  return panes.sort((a, b) => a.index - b.index).map(({ id, url }) => ({ id, url }));
}

async function readPairs(local) {
  const pairs = (await local.get(key))[key] ?? [];
  if (!Array.isArray(pairs)) throw new Error('Couldn’t read saved splits.');
  return pairs.filter(pair => typeof pair?.id === 'string' && validName(pair.name)
    && Array.isArray(pair.urls) && pair.urls.length === 2 && pair.urls.every(safePage));
}

export async function reopenPair({ state, createTab, callBridge, showToast }, pair) {
  const spaceId = state.activeSpaceId;
  const first = await createTab({ url: pair.urls[0], spaceId, active: true });
  if (!first) return;
  const second = await createTab({ url: pair.urls[1], spaceId, active: false });
  if (!second) return showToast('Only the first page opened. The pair is still saved.');

  // A gesture can expire while Chrome creates the tabs. Retry only the
  // guarded native operation, never a toggle or a second round of opens.
  const split = () => callBridge('createSplitView', first.id, second.id);
  try {
    await split();
  } catch {
    showToast('Both pages opened separately.', 'Split', () =>
      split().catch(() => showToast('Couldn’t split these tabs. Select the first tab and try Split View.')));
  }
}

export function splitPairActions(options) {
  const { state, api, openMenu, anchor, showToast } = options;
  if (typeof api.breezerPrivate?.createSplitView !== 'function'
      || [...state.tabs.values()].some(tab => tab.incognito)) return [];

  const local = api.storage.local;
  const menu = items => openMenu(items, anchor.getBoundingClientRect(), anchor);
  const action = (label, run, icon = 'split') => ({
    label, icon, async run() {
      try { await run(); } catch (error) { showToast(error.message || 'Couldn’t access saved splits.'); }
    },
  });
  const current = async () => activePair(await api.tabs.query({ windowId: state.windowId }), state.windowId);
  const change = update => navigator.locks.request(key, async () => {
    const pairs = await readPairs(local);
    await local.set({ [key]: update(pairs) });
  });

  async function save(panes) {
    const urls = panes.map(pane => pane.url);
    const name = window.prompt('Save both page addresses on this device as', urls.map(url => new URL(url).hostname).join(' + '))?.trim();
    if (name == null) return;
    if (!validName(name)) return showToast('Use a name between 1 and 60 characters.');
    const live = await current();
    if (!live || live.some((pane, i) => pane.id !== panes[i].id || pane.url !== urls[i])) {
      return showToast('The split changed. Reopen the menu.');
    }
    await change(pairs => {
      if (pairs.some(pair => pair.name.toLowerCase() === name.toLowerCase())) throw new Error('That name is already in use.');
      return [...pairs, { id: crypto.randomUUID(), name, urls }];
    });
    showToast('Split saved.');
  }

  async function remove(pair) {
    if (!window.confirm(`Remove “${pair.name}” from saved splits? Open tabs will stay open.`)) return;
    await change(pairs => pairs.filter(item => item.id !== pair.id));
    showToast('Saved split removed.');
  }

  return [action('Saved splits…', async () => {
    const [pairs, panes] = await Promise.all([readPairs(local), current()]);
    menu([
      panes ? action('Save current split…', () => save(panes))
        : { label: 'Split two web pages to save', disabled: true },
      ...(pairs.length ? [
        '-', { heading: 'Open together' },
        ...pairs.map(pair => action(pair.name, async () => {
          const saved = (await readPairs(local)).find(item => item.id === pair.id);
          if (!saved) return showToast('This split is no longer saved.');
          await reopenPair(options, saved);
        })),
        '-', action('Remove a saved split…', () => menu([
          { heading: 'Remove a saved split' },
          ...pairs.map(pair => ({ ...action(pair.name, () => remove(pair), 'minus'), danger: true })),
        ]), 'minus'),
      ] : []),
    ]);
  })];
}
