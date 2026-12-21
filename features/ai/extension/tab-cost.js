import { canSleep } from './workspace-organization.js';

const ENABLED = 'breezer.tabCost.enabled';
const STATE = 'breezer.tabCost.samples';
const KEEP = 'breezer.tabCost.keep';
const ALARM = 'breezer-tab-cost';
const LIMIT = 32;
const MAX_GAP = 90_000;
const eligible = tab => tab && Number.isInteger(tab.id) && !tab.pinned && canSleep(tab);
const enabled = async api => (await api.storage.local.get(ENABLED))[ENABLED] === true;
const supported = api => typeof api.breezerPrivate?.getTabCpu === 'function'
  && api.alarms?.onAlarm && api.storage?.session?.onChanged && !api.extension?.inIncognitoContext;

// A baseline and three consecutive minute-long intervals at >=25% of one
// logical core. Keep each batch together long enough to measure large sessions.
export function advanceTabCost(before, tabs, samples, now) {
  const previous = now > before?.at && now - before.at <= MAX_GAP ? before.rows : [];
  const rows = [];
  for (const tab of tabs) {
    const sample = samples.find(row => row.tabId === tab.id);
    if (!eligible(tab) || !sample || sample.shared || !Number.isFinite(sample.cpuPercent)
      || sample.cpuPercent < 25 || typeof sample.intervalId !== 'string' || !sample.intervalId) continue;
    const old = previous?.find(row => row.tabId === tab.id && row.windowId === tab.windowId
      && row.intervalId === sample.intervalId);
    rows.push({ tabId: tab.id, windowId: tab.windowId, intervalId: sample.intervalId,
      streak: Math.min(3, (old?.streak || 0) + 1), percent: Math.round(sample.cpuPercent) });
  }
  return { at: now, rows };
}

export function installTabCostMonitor(api = chrome, now = Date.now) {
  if (!supported(api)) return;
  const { local, session } = api.storage;
  let queue = Promise.resolve();
  const enqueue = task => { queue = queue.then(task).catch(() => {}); };
  const configure = async () => {
    if (await enabled(api)) {
      if (!await api.alarms.get(ALARM)) await api.alarms.create(ALARM, { periodInMinutes: 1 });
    } else {
      await Promise.all([api.alarms.clear(ALARM), session.remove([STATE, KEEP]),
        api.breezerPrivate.getTabCpu([], false)]);
    }
  };
  const sample = async () => {
    if (!await enabled(api)) return configure();
    const stored = await session.get([STATE, KEEP]);
    const before = stored[STATE];
    const keep = new Set(stored[KEEP]);
    const tabs = (await api.tabs.query({ active: false, discarded: false, windowType: 'normal' }))
      .filter(tab => eligible(tab) && !keep.has(tab.id));
    const offset = (before?.offset || 0) % (tabs.length || 1);
    const batch = tabs.slice(offset, offset + LIMIT);
    const samples = await api.breezerPrivate.getTabCpu(batch.map(tab => tab.id), false);
    if (!await enabled(api)) return;
    const next = advanceTabCost(before, batch, samples, now());
    next.round = ((before?.round || 0) + 1) % 4;
    next.offset = next.round ? offset : (offset + LIMIT < tabs.length ? offset + LIMIT : 0);
    await session.set({ [STATE]: next });
  };
  api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) enqueue(sample);
  });
  local.onChanged.addListener(changes => {
    if (changes[ENABLED]) enqueue(configure);
  });
  api.runtime.onStartup?.addListener(() => enqueue(configure));
  api.runtime.onInstalled?.addListener(() => enqueue(configure));
  return { settled: () => queue };
}

async function currentTab(api, row) {
  const [valid] = await api.breezerPrivate.getTabCpu([row.tabId], true);
  if (!valid || valid.shared || valid.tabId !== row.tabId || valid.intervalId !== row.intervalId) return;
  const tab = await api.tabs.get(row.tabId);
  if (eligible(tab) && tab.windowId === row.windowId) return tab;
}

export async function respondToTabCost(api, row, action, now = Date.now()) {
  if (action === 'disable') return api.storage.local.set({ [ENABLED]: false });
  if (!await enabled(api)) return false;
  const stored = await api.storage.session.get([STATE, KEEP]);
  const state = stored[STATE];
  const keep = stored[KEEP] || [];
  if (!state || now < state.at || now - state.at > MAX_GAP || keep.includes(row.tabId)
    || !state.rows.some(item => item.tabId === row.tabId && item.windowId === row.windowId
      && item.intervalId === row.intervalId && item.streak === 3)) return false;
  const tab = await currentTab(api, row);
  if (!tab) return false;
  if (action === 'keep') {
    await api.storage.session.set({ [KEEP]: [...keep, tab.id].slice(-256) });
    return true;
  }
  if (action !== 'sleep') return false;
  return Boolean((await api.tabs.discard(tab.id))?.discarded);
}

export function mountTabCost({ root, windowId, api = chrome }) {
  if (!supported(api)) return;
  const { local, session } = api.storage;
  if (root) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = 'tab-cost-enabled';
    input.className = 'toggle';
    label.className = 'setting-label';
    label.htmlFor = input.id;
    const title = document.createElement('span');
    title.textContent = 'Warn about high background CPU use';
    const detail = document.createElement('small');
    detail.textContent = 'Check eligible tabs once a minute on this device. You choose which tabs to put to sleep.';
    label.append(title, detail);
    root.append(label, input);
    void enabled(api).then(value => { input.checked = value; });
    local.onChanged.addListener(changes => {
      if (changes[ENABLED]) input.checked = changes[ENABLED].newValue === true;
    });
    input.onchange = () => local.set({ [ENABLED]: input.checked }).catch(() => { input.checked = !input.checked; });
  }
  const sidebar = document.getElementById('sidebar');
  if (!Number.isInteger(windowId) || !sidebar) return;
  let warning, expiry, generation = 0, listening = false;
  const hide = () => { generation++; clearTimeout(expiry); warning?.remove(); warning = null; };
  const refresh = async () => {
    const request = ++generation;
    const stored = await session.get([STATE, KEEP]);
    const state = stored[STATE];
    if (request !== generation) return;
    const row = state?.rows.find(item => item.windowId === windowId && item.streak === 3
      && !stored[KEEP]?.includes(item.tabId));
    if (!row || Date.now() < state.at || Date.now() - state.at > MAX_GAP) return hide();
    const tab = await currentTab(api, row).catch(() => null);
    if (request !== generation) return;
    if (!tab) return hide();
    hide();
    warning = document.createElement('div');
    warning.className = 'toast tab-cost-warning';
    warning.setAttribute('role', 'status');
    warning.style.flexWrap = 'wrap';
    warning.style.maxHeight = '75%';
    warning.style.overflow = 'auto';
    const message = document.createElement('span');
    message.style.flexBasis = '100%';
    message.style.overflowWrap = 'anywhere';
    message.textContent = new URL(tab.url).hostname + ' has used CPU for several minutes (' + row.percent + '% of one core last minute).';
    warning.append(message);
    for (const [action, text] of [['sleep', 'Sleep'], ['keep', 'Keep running'], ['disable', 'Disable warnings']]) {
      const button = document.createElement('button');
      button.className = 'toast-action';
      button.textContent = text;
      button.style.flexShrink = '1';
      button.onclick = async () => {
        hide();
        await respondToTabCost(api, row, action).catch(() => false);
      };
      warning.append(button);
    }
    sidebar.append(warning);
    expiry = setTimeout(hide, MAX_GAP - (Date.now() - state.at));
  };
  const update = () => { void refresh().catch(hide); };
  const onSamples = changes => { if (changes[STATE] || changes[KEEP]) update(); };
  const listen = value => {
    if (value === listening) return;
    listening = value;
    if (listening) {
      session.onChanged.addListener(onSamples);
      update();
    } else {
      session.onChanged.removeListener(onSamples);
      hide();
    }
  };
  local.onChanged.addListener(changes => {
    if (changes[ENABLED]) listen(changes[ENABLED].newValue === true);
  });
  void enabled(api).then(listen).catch(hide);
}
