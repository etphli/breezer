import { allDayEvent, meetingLink, readCalendar } from './meeting-calendar.js';

// Interpret floating times once in the importing device's zone. Keep absolute
// instants thereafter, including when the user travels to another time zone.
function wallTime(field) {
  if (field.allDay) {
    if (field.zone !== undefined || !/^\d{8}$/.test(field.value)) return NaN;
    return wallTime({ value: field.value + 'T000000' });
  }
  const match = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(field.value);
  if (!match) return NaN;
  const [, year, month, day, hour, minutes, seconds, utc] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minutes}:${seconds}`;
  const wall = Date.parse(iso + 'Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== iso) return NaN;
  return utc && field.zone !== undefined ? NaN : wall;
}

function instant(field, formatters, wall = wallTime(field)) {
  if (!Number.isFinite(wall) || field.allDay || field.value.endsWith('Z')) return wall;
  const zone = field.zone;
  if (zone !== undefined && (!zone || zone.length > 128)) return NaN;
  if (!formatters.has(zone)) {
    if (formatters.size >= 64) return NaN;
    formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }));
  }
  // Solve for the offset at this date, including daylight-saving transitions.
  let time = wall;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(formatters.get(zone).formatToParts(time).map(p => [p.type, p.value]));
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    if (local === wall) return time;
    time += wall - local;
  }
  return NaN;
}

function duration(value) {
  if (value === undefined) return 30 * 60000;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);
  if (!match) return NaN;
  const [, hours = 0, minutes = 0, seconds = 0] = match;
  return (hours * 3600 + minutes * 60 + Number(seconds)) * 1000;
}

const day = 86400000;
const lastWallTime = Date.UTC(9999, 11, 31, 23, 59, 59);
const floating = field => field.zone === undefined && !field.value.endsWith('Z');

const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function recurrence(value, first, wall) {
  if (value.length > 128) return;
  const rule = new Map();
  for (const part of value.toUpperCase().split(';')) {
    const match = /^(FREQ|COUNT|UNTIL|INTERVAL|BYDAY|WKST)=([A-Z0-9,]+)$/.exec(part);
    if (!match || rule.has(match[1])) return;
    rule.set(match[1], match[2]);
  }
  const frequency = rule.get('FREQ');
  if (!['DAILY', 'WEEKLY'].includes(frequency) || rule.has('COUNT') === rule.has('UNTIL')) return;
  const positive = n => /^\d{1,10}$/.test(n) && Number(n) > 0 && Number(n) <= 2147483647;
  const interval = rule.get('INTERVAL') ?? '1';
  if (!positive(interval) || (rule.has('COUNT') && !positive(rule.get('COUNT')))) return;
  const until = rule.get('UNTIL');
  // A floating DTSTART needs a floating UNTIL. Named zones and UTC need UTC.
  if (until && until.endsWith('Z') === floating(first)) return;
  const limit = until ? wallTime({ value: until, allDay: first.allDay }) : Infinity;
  if (Number.isNaN(limit)) return;
  const weekStart = weekdays.indexOf(rule.get('WKST') ?? 'MO');
  if (weekStart < 0) return;
  let offsets = [0];
  if (rule.has('BYDAY')) {
    if (frequency !== 'WEEKLY') return;
    const days = new Set(rule.get('BYDAY').split(','));
    if ([...days].some(name => !weekdays.includes(name))) return;
    const position = weekday => (weekday - weekStart + 7) % 7;
    const origin = position(new Date(wall).getUTCDay());
    offsets = [...days].map(name => position(weekdays.indexOf(name)) - origin).sort((a, b) => a - b);
    if (!offsets.includes(0)) return; // DTSTART must match the pattern.
  }
  return { offsets, step: day * (frequency === 'WEEKLY' ? 7 : 1) * interval,
    count: Number(rule.get('COUNT') ?? Infinity), limit, floating: floating(first) };
}

function occurrences(fields, formatters, now, budget) {
  const first = fields.get('DTSTART');
  const wall = wallTime(first);
  const start = instant(first, formatters, wall);
  const end = fields.get('DTEND');
  if (end && !!end.allDay !== !!first.allDay) return [];
  const span = fields.get('DURATION')?.value;
  let length;
  if (end) length = instant(end, formatters) - start;
  else if (first.allDay) {
    const match = /^P(\d+)(D|W)$/.exec(span ?? 'P1D');
    if (!match) return [];
    length = Number(match[1]) * day * (match[2] === 'W' ? 7 : 1);
  } else length = duration(span);
  if (!Number.isFinite(start) || !Number.isSafeInteger(length) || length <= 0) return [];

  // DATE values use a UTC calendar for arithmetic only. Resolve each boundary
  // at local midnight so a day may span 23 or 25 hours.
  function occurrence(time) {
    if (!first.allDay) return { start: time, end: time + length };
    if (time + length > lastWallTime) return;
    const startDate = new Date(time).toISOString().slice(0, 10);
    const endDate = new Date(time + length).toISOString().slice(0, 10);
    return allDayEvent(startDate, endDate);
  }
  if (!fields.has('RRULE')) {
    const item = occurrence(start);
    return item?.end > now ? [item] : [];
  }

  const rule = recurrence(fields.get('RRULE').value, first, wall);
  if (!rule) return [];
  const excluded = new Set();
  for (const field of fields.get('EXDATE') || []) {
    for (const value of field.value.split(',', budget.remaining + 1)) {
      if (budget.remaining <= 0) { budget.limited = true; return []; }
      budget.remaining--;
      if (!!field.allDay !== !!first.allDay) return [];
      const exception = { ...field, value };
      if (floating(exception) !== rule.floating) return [];
      const time = instant(exception, formatters);
      if (!Number.isFinite(time)) return [];
      excluded.add(time);
    }
  }

  // Jump over elapsed years, allowing for zone offsets and ongoing meetings.
  // Advance the wall clock, then resolve the zone separately for each date.
  const { offsets, step } = rule;
  const cycle = Math.max(0, Math.floor((now - length - wall - day - offsets.at(-1) * day) / step));
  // Slots before DTSTART in its first week do not consume COUNT. Exclusions do.
  const initial = offsets.indexOf(0);
  const index = Math.max(initial, cycle * offsets.length);
  const times = [];
  for (let i = index; i - initial < rule.count; i++) {
    const local = wall + Math.floor(i / offsets.length) * step + offsets[i % offsets.length] * day;
    if (local > lastWallTime || local > rule.limit + day) break;
    if (i - index >= 512 || budget.remaining <= 0) { budget.limited = true; break; }
    budget.remaining--;
    const time = instant(first, formatters, local);
    if (!Number.isFinite(time)) return []; // Nonexistent local time.
    if ((rule.floating ? local : time) > rule.limit) break;
    if (excluded.has(time)) continue;
    const item = occurrence(time);
    if (item?.end > now) times.push(item);
  }
  return times;
}

export function importMeetings(text, now = Date.now()) {
  if (text.length > 1048576) throw new Error('Choose a calendar up to 1 MB.');
  const events = [], entries = [], formatters = new Map(), byUid = new Map();
  const budget = { remaining: 4096, limited: false };
  let entry, nested = 0, count = 0;
  for (const line of text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      if (++count > 4096) throw new Error('Too many calendar entries.');
      entry = new Map();
      nested = 0;
      continue;
    }
    if (!entry) continue;
    if (/^BEGIN:/i.test(line)) { nested++; continue; }
    if (nested && /^END:/i.test(line)) { nested--; continue; }
    if (nested) continue;
    if (/^END:VEVENT$/i.test(line)) {
      const uid = entry.get('UID')?.value;
      // Resolve conflicts before expansion, even when a detached cancellation
      // follows its master. Exact duplicates only need expanding once.
      if (uid && byUid.has(uid)) {
        const previous = byUid.get(uid);
        if (previous && previous !== JSON.stringify([...entry])) byUid.set(uid, null);
      } else {
        if (uid) byUid.set(uid, JSON.stringify([...entry]));
        entries.push(entry);
      }
      entry = null;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 1) {
      if (/^(RRULE|RDATE|EXRULE|EXDATE|RECURRENCE-ID)\b/i.test(line)) entry.set('INVALID', true);
      continue;
    }
    const params = line.slice(0, colon).split(';');
    const name = params[0].toUpperCase();
    const zone = params.find(p => /^TZID=/i.test(p))?.slice(5).replace(/^"|"$/g, '');
    const field = { value: line.slice(colon + 1), zone };
    if (['DTSTART', 'DTEND', 'EXDATE'].includes(name)) {
      const types = params.filter(p => /^VALUE=/i.test(p));
      if (params.filter(p => /^TZID=/i.test(p)).length > 1 || types.length > 1
          || (types.length && !/^VALUE=DATE(-TIME)?$/i.test(types[0]))) entry.set('INVALID', true);
      if (/^VALUE=DATE$/i.test(types[0])) field.allDay = true;
    }
    if (name === 'EXDATE') {
      if (!entry.has(name)) entry.set(name, []);
      entry.get(name).push(field);
    } else {
      if ((name === 'RRULE' && params.length > 1)
          || (entry.has(name) && ['UID', 'RRULE', 'DTSTART', 'DTEND', 'DURATION', 'STATUS'].includes(name))) {
        entry.set('INVALID', true);
      }
      entry.set(name, field);
    }
  }

  for (const fields of entries) {
    const uid = fields.get('UID')?.value;
    if ((uid && !byUid.get(uid)) || !fields.has('DTSTART') || fields.get('STATUS')?.value.toUpperCase() === 'CANCELLED'
        || ['INVALID', 'RDATE', 'EXRULE', 'RECURRENCE-ID'].some(name => fields.has(name))
        || (fields.has('EXDATE') && !fields.has('RRULE')) || (fields.has('DURATION') && fields.has('DTEND'))) continue;
    try {
      const times = occurrences(fields, formatters, now, budget);
      if (!times.length) continue;
      const title = fields.get('SUMMARY')?.value.replace(/\\([nN,;\\])/g, (_, ch) => /n/i.test(ch) ? ' ' : ch).trim().slice(0, 160) || (times[0].allDay ? 'All-day event' : 'Meeting');
      const url = ['CONFERENCE', 'X-GOOGLE-CONFERENCE', 'URL', 'LOCATION']
        .map(name => meetingLink(fields.get(name)?.value)).find(Boolean);
      count += times.length - 1;
      for (const time of times) events.push({ ...time, title, url });
    } catch { /* Skip unknown calendar time zones. */ }
  }
  return { events: readCalendar({ events }, now).events, count, limited: budget.limited };
}
