import { changeCalendar, dismissMeeting, meetingLink, observeCalendar, readCalendar } from './meeting-calendar.js';
import { importMeetings } from './meeting-calendar-ics.js';

const $ = id => document.getElementById(id);
const report = text => { $('status').textContent = text; };
const failure = () => report('Couldn’t save the calendar. Reload this page and try again.');
$('enabled').onchange = () => {
  const enabled = $('enabled').checked;
  changeCalendar(calendar => { calendar.enabled = enabled; })
    .then(() => report(enabled ? '' : 'Reminders are off. Your events are still saved.'), failure);
};
$('lead').onchange = () => {
  if (!$('lead').reportValidity()) return;
  const lead = $('lead').valueAsNumber;
  changeCalendar(calendar => { calendar.lead = lead; }).then(() => report(''), failure);
};
$('clear').onclick = () => {
  if (confirm('Remove all calendar events from this profile?')) {
    changeCalendar(calendar => { calendar.events = []; }).then(() => report('Events cleared.'), failure);
  }
};

async function add(events, count, limited = false) {
  let added = 0;
  await changeCalendar(calendar => {
    if (!calendar.enabled) return;
    for (const event of readCalendar({ events }).events) {
      if (calendar.events.length >= 250) break;
      if (calendar.events.some(item => item.id === event.id)) continue;
      calendar.events.push(event);
      added++;
    }
  });
  report(`Added ${added}. Skipped ${count - added}.` + (added < count ? ' Check for duplicates, unsupported events or the 250-event limit.' : '')
    + (limited ? ' Some recurrences exceeded the import limit.' : ''));
  return added;
}

$('add').onsubmit = async event => {
  event.preventDefault();
  const start = new Date($('start').value).getTime();
  const end = start + $('duration').valueAsNumber * 60000;
  const title = $('title').value.trim();
  const url = meetingLink($('url').value);
  const companion = meetingLink($('companion').value);
  if (!title) return report('Enter a meeting name.');
  if (!Number.isFinite(end) || end <= Date.now()) return report('Choose a meeting that hasn’t ended.');
  if (($('url').value && !url) || ($('companion').value && !companion)) return report('Use HTTPS links without embedded credentials.');
  if (companion && (!url || companion === url)) return report('Enter a call link and a different companion link.');
  try {
    if (await add([{ title, start, end, url, companion }], 1)) $('add').reset();
  } catch { failure(); }
};

$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  $('file').value = '';
  if (file.size > 1048576) return report('Choose a calendar up to 1 MB.');
  try {
    const { events, count, limited } = importMeetings(await file.text());
    if (!count) return report('No calendar events found. Choose an .ics file.');
    await add(events, count, limited);
  } catch { report('Couldn’t import the calendar. Check the file and try again.'); }
};

function agendaRow(event) {
  const row = document.createElement('article');
  const time = document.createElement('time');
  time.dateTime = event.startDate ?? new Date(event.start).toISOString();
  const name = document.createElement('strong');
  name.dir = 'auto';
  name.textContent = event.title;
  const actions = document.createElement('div');
  actions.className = 'actions';
  row.append(time, name, actions);
  function button(text, run) {
    const element = document.createElement('button');
    element.textContent = text;
    element.onclick = async () => {
      element.disabled = true;
      try { await run(); }
      catch { report('Couldn’t complete that action. Check your tabs and try again.'); }
      finally { element.disabled = false; }
    };
    actions.append(element);
  }
  if (event.url) button('Join ' + new URL(event.url).hostname, () => chrome.tabs.create({ url: event.url }));
  if (event.companion) {
    const details = document.createElement('small');
    details.textContent = 'Companion · ' + new URL(event.companion).hostname;
    actions.prepend(details);
    const group = async temporary => {
      const opened = await chrome.runtime.sendMessage({ type: 'open-meeting-group', id: event.id, temporary });
      if (!opened) report('Couldn’t group the meeting. Check for open tabs before retrying.');
    };
    button('Open temporary group', () => group(true));
    button('Open and keep group', () => group(false));
  }
  if (!event.allDay && !event.dismissed) button('Dismiss', () => dismissMeeting(event.id));
  button('Remove', () => changeCalendar(calendar => {
    calendar.events = calendar.events.filter(item => item.id !== event.id);
  }));
  return row;
}

let previous = '';
observeCalendar((calendar, active, now) => {
  $('enabled').disabled = false;
  $('enabled').checked = calendar.enabled;
  $('lead').disabled = !calendar.enabled;
  if (document.activeElement !== $('lead')) $('lead').value = calendar.lead;
  $('editor').hidden = !calendar.enabled;
  const events = calendar.enabled ? calendar.events.filter(item => item.end > now) : [];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $('zone').textContent = 'Times shown in ' + zone;
  $('clear').disabled = !events.length;
  const signature = JSON.stringify(events);
  if (previous !== signature) {
    previous = signature;
    $('agenda').replaceChildren(...events.map(agendaRow));
    if (!events.length) $('agenda').textContent = 'Add a meeting below or import a calendar file.';
  }
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  const labels = new Map(active.map(({ event, label }) => [event.id, label]));
  events.forEach((event, i) => {
    const label = event.dismissed ? 'Dismissed' : labels.get(event.id);
    $('agenda').children[i].firstChild.textContent = event.allDay
      ? dates.formatRange(event.start, event.end - 1) + ' · All day'
      : format.format(event.start) + (label ? ' · ' + label : '');
  });
});
