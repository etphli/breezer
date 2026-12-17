import { MEMBERS_KEY } from './workspace-store.js';

export const calendarKey = 'meetingCalendar.v1';
const groupsKey = 'meetingCalendar.groups';
const minute = 60000;

export function meetingLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value)
      || /[\s\\\x00-\x1f]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.username || url.password ? '' : url.href;
  } catch { return ''; }
}

export function allDayEvent(startDate, endDate) {
  const midnight = date => /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + 'T00:00') : NaN;
  return { allDay: true, startDate, endDate, start: midnight(startDate), end: midnight(endDate) };
}

export function readCalendar(raw, now = Date.now()) {
  const events = new Map();
  for (const item of Array.isArray(raw?.events) ? raw.events : []) {
    const dates = item?.allDay === true ? allDayEvent(item.startDate, item.endDate) : null;
    const start = dates ? dates.start : item?.start;
    if (!Number.isSafeInteger(start) || start > 8640000000000000
        || typeof item.title !== 'string' || !item.title.trim()) continue;
    const end = dates ? dates.end : Number.isSafeInteger(item.end) ? item.end : start + 30 * minute;
    if (!Number.isSafeInteger(end) || end <= now || end <= start || end > 8640000000000000) continue;
    const title = item.title.trim().slice(0, 160);
    const url = dates ? '' : meetingLink(item.url);
    const companion = url && meetingLink(item.companion);
    const id = JSON.stringify(dates ? [dates.startDate, title, dates.endDate] : [start, title, url]);
    if (!events.has(id)) events.set(id, { id, title, url, companion, start, end, ...dates, dismissed: !dates && item.dismissed === true });
  }
  const lead = Number.isInteger(raw?.lead) ? Math.max(5, Math.min(60, raw.lead)) : 10;
  return { enabled: raw?.enabled === true, lead, events: [...events.values()].sort((a,b) => a.start - b.start).slice(0, 250) };
}

export async function changeCalendar(update, api = chrome) {
  return navigator.locks.request(calendarKey, async () => {
    const calendar = readCalendar((await api.storage.local.get(calendarKey))[calendarKey]);
    update(calendar);
    await api.storage.local.set({ [calendarKey]: readCalendar(calendar) });
  });
}

// Keep one deadline per open view. There is no worker alarm, interval or account sync.
export function countdown(calendar, now) {
  let next = Infinity;
  const active = [];
  if (calendar.enabled) for (const event of calendar.events) {
    if (event.end <= now) continue;
    next = Math.min(next, event.end);
    if (event.allDay || event.dismissed) continue;
    const threshold = event.start - calendar.lead * minute;
    if (threshold > now) { next = Math.min(next, threshold); continue; }
    const remaining = Math.ceil((event.start - now) / minute);
    active.push({ event, label: remaining > 0 ? `In ${remaining} min` : 'In progress' });
    if (remaining > 0) next = Math.min(next, event.start - (remaining - 1) * minute);
  }
  return { active, next };
}

export function observeCalendar(render, api = chrome) {
  let calendar, timer, revision = 0;
  function refresh() {
    clearTimeout(timer);
    if (!calendar) return;
    const now = Date.now();
    const { active, next } = countdown(calendar, now);
    render(calendar, active, now);
    if (Number.isFinite(next)) timer = setTimeout(refresh, Math.min(next - now, 2147483647));
  }
  function receive(value) {
    revision++;
    calendar = readCalendar(value);
    refresh();
  }
  function changed(changes) {
    if (changes[calendarKey]) receive(changes[calendarKey].newValue);
  }
  api.storage.local.onChanged.addListener(changed);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  api.storage.local.get(calendarKey).then(data => { if (!revision) receive(data[calendarKey]); });
  return () => {
    revision++;
    clearTimeout(timer);
    api.storage.local.onChanged.removeListener(changed);
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

export function dismissMeeting(id) {
  return changeCalendar(calendar => {
    const event = calendar.events.find(item => item.id === id);
    if (event) event.dismissed = true;
  });
}

export function mountMeetingCalendar({ sidebar, state }) {
  if (!sidebar || sidebar.querySelector('#meeting-reminders') || !globalThis.chrome?.storage?.local?.onChanged) return;
  const tile = document.createElement('section');
  tile.id = 'meeting-reminders';
  tile.setAttribute('aria-label', 'Meeting reminders');
  tile.hidden = true;
  sidebar.insertBefore(tile, sidebar.querySelector('#space-pane'));
  let styled = false;
  return observeCalendar((calendar, active) => {
    tile.hidden = !active.length;
    if (!active.length) { tile.replaceChildren(); return; }
    if (!styled) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = 'meeting-calendar-sidebar.css';
      document.head.append(css);
      styled = true;
    }
    const existing = new Map([...tile.children].map(row => [row.dataset.id, row]));
    active.forEach(({ event, label }, index) => {
      let row = existing.get(event.id);
      existing.delete(event.id);
      if (!row) {
        row = document.createElement('div');
        row.dataset.id = event.id;
        const time = document.createElement('strong');
        time.setAttribute('role', 'status');
        const title = document.createElement('span');
        title.textContent = event.title;
        title.dir = 'auto';
        row.append(time, title);
        const button = (text, action) => {
          const element = document.createElement('button');
          element.textContent = text;
          element.onclick = async () => {
            element.disabled = true;
            try { await action(); }
            catch { time.textContent = 'Couldn’t complete action'; }
            finally { element.disabled = false; }
          };
          row.append(element);
        };
        const windowId = state?.windowId;
        if (event.url) button('Join ' + new URL(event.url).hostname, () => chrome.tabs.create({ url: event.url, windowId }));
        button('Details', () => chrome.tabs.create({ url: chrome.runtime.getURL('meeting-calendar.html'), windowId }));
        button('Dismiss', () => dismissMeeting(event.id));
      }
      if (row.firstChild.textContent !== label) row.firstChild.textContent = label;
      if (tile.children[index] !== row) tile.insertBefore(row, tile.children[index] || null);
    });
    for (const row of existing.values()) row.remove();
  });
}

// Only groups created here and recorded in this browser session are candidates.
// A rename, a pin, a navigation or any ambiguity leaves the user's tabs alone.
async function checkGroup(api, record) {
  const { groupId, callId, windowId, url, title } = record;
  const group = await api.tabGroups.get(groupId);
  if (group.windowId !== windowId || group.title !== title || group.pinned || group.saved || group.shared) return false;
  const members = (await api.storage.local.get(MEMBERS_KEY))[MEMBERS_KEY];
  if (members?.tabs?.[callId]?.e) return false;
  const tabs = await api.tabs.query({ groupId, windowId });
  const call = tabs.find(tab => tab.id === callId);
  if (!call || call.pinned || call.incognito || call.groupId !== groupId || call.windowId !== windowId
      || (call.pendingUrl || call.url) !== url) return false;
  if (tabs.length > 1) {
    record.companions = tabs.filter(tab => tab.id !== callId).map(tab => tab.id);
    return true;
  }
  await api.tabs.ungroup(callId);
  return false;
}

export function registerMeetingCalendar(api) {
  if (!api?.storage?.session || !api.tabs?.onRemoved || !api.runtime?.onMessage || !api.tabGroups?.get) return;
  let pending = Promise.resolve();
  function serialize(task) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }
  // This worker is the sole writer. Avoid reading session storage on every tab close.
  let tracked;
  const records = async () => tracked ??= (await api.storage.session.get(groupsKey))[groupsKey] || [];
  async function save(groups) {
    tracked = groups;
    if (groups.length) await api.storage.session.set({ [groupsKey]: groups });
    else await api.storage.session.remove(groupsKey);
  }

  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'open-meeting-group' || sender.url !== api.runtime.getURL('meeting-calendar.html')
        || sender.tab?.incognito || !Number.isInteger(sender.tab?.windowId)) return;
    serialize(async () => {
      const calendar = readCalendar((await api.storage.local.get(calendarKey))[calendarKey]);
      const event = calendar.events.find(item => item.id === message.id);
      if (!calendar.enabled || !event?.url || !event.companion || event.url === event.companion) return false;
      const windowId = sender.tab.windowId;
      const call = await api.tabs.create({ windowId, url: event.url });
      const companion = await api.tabs.create({ windowId, url: event.companion, active: false });
      const groupId = await api.tabs.group({ tabIds: [call.id, companion.id] });
      const title = event.title;
      await api.tabGroups.update(groupId, { title });
      if (message.temporary === true) {
        const groups = await records();
        groups.push({ groupId, callId: call.id, companions: [companion.id], windowId, url: event.url, title });
        await save(groups);
      }
      return true;
    }).then(respond, () => respond(false));
    return true;
  });

  api.tabs.onRemoved.addListener((id, info) => serialize(async () => {
    const groups = await records();
    if (!groups.some(record => record.callId === id || record.companions.includes(id))) return;
    const keep = [];
    for (const record of groups) {
      if (record.callId === id) continue;
      if (record.windowId !== info.windowId || !record.companions.includes(id)) { keep.push(record); continue; }
      if (info.isWindowClosing) continue;
      try {
        if (await checkGroup(api, record)) keep.push(record);
      } catch { /* A closed or moved group is no longer ours. */ }
    }
    await save(keep);
  }));
  api.storage.local.onChanged.addListener(changes => {
    if (changes[calendarKey] && !changes[calendarKey].newValue?.enabled) {
      serialize(() => save([]));
    }
  });
}
