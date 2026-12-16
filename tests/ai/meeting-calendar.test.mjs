import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarKey, countdown, meetingLink, observeCalendar, readCalendar, registerMeetingCalendar } from '../../features/ai/extension/meeting-calendar.js';
import { importMeetings } from '../../features/ai/extension/meeting-calendar-ics.js';

const minute = 60000;
const start = Date.UTC(2036, 0, 1, 12);
const event = { title: 'Review', start, url: 'https://call.example/1', companion: 'https://agenda.example/1' };

test('countdowns start at both limits, expire and dismiss one occurrence only', () => {
  for (const lead of [5, 60]) {
    const threshold = start - lead * minute;
    const calendar = readCalendar({ enabled: true, lead, events: [event, event, { ...event, start: start + minute }] }, threshold);
    assert.deepEqual(countdown(calendar, threshold - 1), { active: [], next: threshold });
    assert.deepEqual(countdown(calendar, threshold).active.map(item => item.label), [`In ${lead} min`]);
    calendar.events[0].dismissed = true;
    assert.equal(countdown(calendar, start).active[0].event.start, start + minute);
    assert.equal(countdown(calendar, start + minute).active[0].label, 'In progress');
    assert.deepEqual(countdown(calendar, start + 31 * minute), { active: [], next: Infinity });
    calendar.enabled = false;
    assert.deepEqual(countdown(calendar, start), { active: [], next: Infinity });
  }
  assert.equal(readCalendar({ lead: 1 }).lead, 5);
  assert.equal(readCalendar({ lead: 61 }).lead, 60);
  assert.equal(readCalendar().enabled, false);
});

test('ICS handles named zones, folds, nested alarms and travel without duplicates', () => {
  const block = fields => 'BEGIN:VEVENT\r\n' + fields + '\r\nEND:VEVENT';
  const sample = [
    block('DTSTART;TZID=America/New_York:20360101T070000\nSUMMARY:Rev\n iew\nURL:https://call.example/1\nBEGIN:VALARM\nSUMMARY:Wrong\nEND:VALARM'),
    block('DTSTART:20360101T120000Z\nSUMMARY:Review\nURL:https://call.example/1'),
    block('DTSTART;TZID=Australia/Sydney:20360101T230000\nSUMMARY:Other\nDURATION:PT1H15M\nURL:javascript:alert(1)'),
    block('DTSTART;TZID=Invalid/Nowhere:20360101T120000'),
    block('DTSTART:20360231T120000Z'),
    block('DTSTART;VALUE=DATE:20360231'),
    block('DTSTART:20360101T120000Z\nSTATUS:CANCELLED'),
    block('DTSTART:20360101T120000Z\nRRULE:FREQ=DAILY'),
  ].join('\n');
  const prior = process.env.TZ;
  try {
    process.env.TZ = 'Pacific/Auckland';
    const first = importMeetings(sample, start - minute);
    assert.deepEqual(first.events.map(item => [item.start, item.title, item.url]), [[start, 'Review', event.url], [start, 'Other', '']]);
    assert.equal(first.events[1].end, start + 75 * minute);
    process.env.TZ = 'America/Chicago';
    assert.deepEqual(importMeetings(sample, start - minute), first);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test('only HTTPS links without credentials or control characters open', () => {
  for (const link of ['file:///tmp/file', 'http://localhost/', 'javascript:alert(1)', 'https://user:pass@host/', 'https://a\nb/', 'chrome://settings']) {
    assert.equal(meetingLink(link), '');
  }
});

function fixture() {
  const channel = () => ({ addListener(listener) { this.fire = listener; } });
  const session = {}, local = { [calendarKey]: readCalendar({ enabled: true, events: [{ ...event, start: Date.now() + minute }] }) };
  const tabs = [], ungrouped = [], group = { id: 15, windowId: 4 };
  const api = {
    runtime: { onMessage: channel(), getURL: name => 'chrome-extension://fixture/' + name },
    storage: {
      session: { get: async () => structuredClone(session), set: async data => Object.assign(session, data), remove: async key => delete session[key] },
      local: { get: async () => local, onChanged: channel() },
    },
    tabs: {
      onRemoved: channel(),
      create: async options => {
        const tab = { id: tabs.length + 1, ...options };
        tabs.push(tab);
        return tab;
      },
      group: async () => { tabs.forEach(tab => tab.groupId = group.id); return group.id; },
      query: async () => tabs,
      ungroup: async id => ungrouped.push(id),
    },
    tabGroups: { get: async () => group, update: async (_, props) => Object.assign(group, props) },
  };
  registerMeetingCalendar(api);
  const open = (temporary = true) => new Promise(resolve => api.runtime.onMessage.fire({
    type: 'open-meeting-group', temporary, id: local[calendarKey].events[0].id,
  }, { url: api.runtime.getURL('meeting-calendar.html'), tab: { windowId: 4 } }, resolve));
  const remove = id => {
    tabs.splice(tabs.findIndex(tab => tab.id === id), 1);
    return api.tabs.onRemoved.fire(id, { windowId: 4 });
  };
  return { group, tabs, ungrouped, local, open, remove, api };
}

test('only the tracked call is ungrouped after the last companion closes, including after worker restart', async () => {
  const f = fixture();
  assert.equal(await f.open(), true);
  assert.deepEqual(f.tabs.map(tab => tab.url), [event.url, event.companion]);
  f.tabs[0].audible = true;
  f.tabs.push({ id: 3, groupId: 15 });
  await f.remove(2);
  assert.deepEqual(f.ungrouped, []);
  registerMeetingCalendar(f.api);
  await f.remove(3);
  assert.deepEqual(f.ungrouped, [1]);
  assert.equal(f.tabs[0].audible, true);
});

test('preserves kept, pinned, renamed, shared, redirected, disconnected and unrelated groups', async () => {
  for (const type of ['kept', 'pinned', 'tab', 'workspace', 'renamed', 'shared', 'redirect', 'disabled', 'call closed']) {
    const f = fixture();
    await f.open(type !== 'kept');
    if (type === 'pinned') f.group.pinned = true;
    if (type === 'tab') f.tabs[0].pinned = true;
    if (type === 'workspace') f.local['workspace.members.v1'] = { tabs: { 1: { e: 'pin' } } };
    if (type === 'renamed') f.group.title = 'Mine';
    if (type === 'shared') f.group.shared = true;
    if (type === 'redirect') f.tabs[0].url = 'https://elsewhere.example/';
    if (type === 'disabled') f.api.storage.local.onChanged.fire({ [calendarKey]: { newValue: { enabled: false } } });
    await f.remove(type === 'call closed' ? 1 : 2);
    assert.deepEqual(f.ungrouped, [], type);
  }
});

test('disconnect and disposal cancel the only scheduled countdown deadline', async t => {
  const timers = new Set();
  t.mock.method(globalThis, 'setTimeout', callback => { timers.add(callback); return callback; });
  t.mock.method(globalThis, 'clearTimeout', callback => timers.delete(callback));
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  let listener;
  const onChanged = {
    addListener(fn) { listener = fn; },
    removeListener(fn) { assert.equal(fn, listener); listener = null; },
  };
  const dispose = observeCalendar(() => {}, { storage: { local: { onChanged, get: async () => ({}) } } });
  await Promise.resolve();
  assert.equal(timers.size, 0);
  const update = enabled => listener({ [calendarKey]: { newValue: { enabled, events: [{ ...event, start: Date.now() + minute }] } } });
  update(true);
  window.dispatchEvent(new Event('focus'));
  assert.equal(timers.size, 1);
  update(false);
  assert.equal(timers.size, 0);
  update(true);
  dispose();
  assert.equal(timers.size, 0);
  assert.equal(listener, null);
});

const series = (rule, extra = '', first = ':20360101T120000Z') =>
  ['BEGIN:VEVENT', 'UID:review', 'SUMMARY:Review', 'DTSTART' + first, 'RRULE:' + rule, extra, 'END:VEVENT'].join('\r\n');

test('daily count includes exclusions and elapsed dates, preserves ongoing meetings and deduplicates', () => {
  const sample = series('FREQ=DAILY;COUNT=6;INTERVAL=2', [
    'DTEND:20360101T130000Z', 'EXDATE:20360103T120000Z,20360105T120000Z',
    'EXDATE:20360109T120000Z', 'URL:https://user:secret@call.example/',
  ].join('\r\n'));
  const { events, count } = importMeetings([sample, sample].join('\n'), start + minute);
  assert.deepEqual(events.map(e => e.start), [1, 7, 11].map(d => Date.UTC(2036, 0, d, 12)));
  assert.ok(events.every(e => e.end - e.start === 60 * minute && !e.url && !e.companion));
  assert.ok(count >= events.length);
  assert.equal(importMeetings(sample, start + 60 * minute).events.length, 2);
});

test('weekly local time survives daylight saving, including UTC UNTIL and named exclusions', () => {
  const sample = series('FREQ=WEEKLY;UNTIL=20240317T130000Z',
    'DURATION:PT45M\nEXDATE;TZID=America/New_York:20240310T090000', ';TZID=America/New_York:20240303T090000');
  const { events } = importMeetings(sample, 0);
  assert.deepEqual(events.map(e => e.start), [Date.UTC(2024, 2, 3, 14), Date.UTC(2024, 2, 17, 13)]);
  assert.ok(events.every(e => e.end - e.start === 45 * minute));
});

test('ambiguous overrides, invalid exclusions and unsupported rules skip the series', () => {
  for (const rule of ['FREQ=DAILY', 'FREQ=MONTHLY;COUNT=3', 'FREQ=DAILY;COUNT=0',
    'FREQ=DAILY;COUNT=2;BYDAY=MO', 'FREQ=WEEKLY;COUNT=2;COUNT=3', 'FREQ=DAILY;COUNT=3;INTERVAL=-1',
    'FREQ=DAILY;COUNT=2;UNTIL=20360103T120000Z', 'FREQ=DAILY;UNTIL=20360103T120000',
    'FREQ=DAILY;UNTIL=20360231T120000Z', 'FREQ=DAILY;COUNT=1e5']) {
    assert.deepEqual(importMeetings(series(rule), 0).events, [], rule);
  }
  for (const extra of ['EXDATE:bad', 'EXDATE:20360101T120000', 'EXDATE;VALUE=DATE:20360101', 'RRULE:FREQ=DAILY;COUNT=2',
    'RDATE:20360103T120000Z', 'STATUS:CANCELLED', 'EXRULE:FREQ=DAILY']) {
    assert.deepEqual(importMeetings(series('FREQ=DAILY;COUNT=2', extra), 0).events, [], extra);
  }
  const master = series('FREQ=DAILY;COUNT=2');
  const override = 'BEGIN:VEVENT\nUID:review\nRECURRENCE-ID:20360102T120000Z\nSTATUS:CANCELLED\nEND:VEVENT';
  for (const pair of [[master, override], [override, master]]) assert.deepEqual(importMeetings(pair.join('\n'), 0).events, []);
});

test('huge sequences jump to active dates and respect per-file work and storage limits', () => {
  const huge = series('FREQ=DAILY;COUNT=2147483647', '', ':19000101T120000Z');
  const sample = Array.from({ length: 30 }, (_, i) => huge.replace('UID:review', 'UID:' + i)).join('\n');
  const result = importMeetings(sample, start);
  assert.equal(result.events.length, 250);
  assert.equal(result.events[0].start, start);
  assert.equal(result.limited, true);
  assert.ok(result.count <= 4096 + 30);
  assert.throws(() => importMeetings('x'.repeat(1048577)), /1 MB/);
  assert.throws(() => importMeetings('BEGIN:VEVENT\nEND:VEVENT\n'.repeat(4097)), /Too many/);
});

test('weekly slots respect week starts, partial weeks, COUNT and exclusions across DST', () => {
  const first = ';TZID=America/New_York:20240303T090000';
  const rule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU,MO;COUNT=5';
  const dates = (suffix, exceptions = '', now = 0) =>
    importMeetings(series(rule + suffix, exceptions, first), now).events.map(e => e.start);
  const march = (d, h = 13) => Date.UTC(2024, 2, d, h);
  assert.deepEqual(dates(''), [march(3, 14), march(11), march(17), march(25), march(31)]);
  assert.deepEqual(dates(';WKST=SU'), [march(3, 14), march(4, 14), march(17), march(18), march(31)]);
  assert.deepEqual(dates(';WKST=MO', 'EXDATE;TZID=America/New_York:20240311T090000\nEXDATE:20240325T130000Z',
    march(11)), [march(17), march(31)]);
  const until = series('FREQ=WEEKLY;BYDAY=SU,MO;UNTIL=20240311T130000Z', '', first);
  assert.deepEqual(importMeetings(until, 0).events.map(e => e.start),
    [march(3, 14), march(4, 14), march(10), march(11)]);
});

test('weekly jumps preserve the final slot and bound large imports', () => {
  const first = ':19000101T120000Z';
  const sample = n => series('FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=' + n, '', first);
  const now = Date.UTC(1900, 0, 1 + 70000, 12);
  assert.deepEqual(importMeetings(sample(30002), now).events.map(e => e.start), [now, now + 2 * 86400000]);
  const huge = importMeetings(sample(2147483647), now);
  assert.equal(huge.limited, true);
  assert.equal(huge.events.length, 250);
  for (const part of ['BYDAY=1TU', 'BYDAY=TU,', 'BYDAY=WE,TH', 'WKST=XX', 'BYDAY=TU;BYDAY=WE']) {
    assert.deepEqual(importMeetings(series('FREQ=WEEKLY;COUNT=2;' + part), 0).events, [], part);
  }
});

test('all-day dates retain local boundaries, skip exceptions and never become calls', () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const first = ';VALUE=DATE:20240310';
    const rule = 'FREQ=WEEKLY;BYDAY=SU,MO;UNTIL=20240317';
    const sample = series(rule, 'URL:https://example.org/\nEXDATE;VALUE=DATE:20240311', first);
    const events = importMeetings(sample, 0).events;
    assert.deepEqual(events.map(e => e.startDate), ['2024-03-10', '2024-03-17']);
    assert.equal(events[0].end - events[0].start, 23 * 3600000);
    assert.ok(events.every(e => e.allDay && !e.url && !e.companion));
    const calendar = readCalendar({ enabled: true, events }, 0);
    assert.deepEqual(countdown(calendar, events[0].start), { active: [], next: events[0].end });
    for (const extra of ['DTEND;VALUE=DATE:20240312', 'DURATION:P2D']) {
      const [item] = importMeetings(series(rule, extra, first), 0).events;
      assert.equal(item.endDate, '2024-03-12');
      assert.equal(item.end - item.start, 47 * 3600000);
    }
    for (const extra of ['DTEND:20240312T000000', 'DURATION:PT24H', 'EXDATE:20240311T000000']) {
      assert.deepEqual(importMeetings(series(rule, extra, first), 0).events, []);
    }
    process.env.TZ = 'Pacific/Auckland';
    const [local] = readCalendar(calendar, 0).events;
    assert.equal(local.start, new Date(2024, 2, 10).getTime());
    assert.equal(local.id, events[0].id);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});
