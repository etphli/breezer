import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { newtabRenderer } from './fixtures/organato-main-port/newtab-render.mjs';
import { installFixture } from './newtab-browser-fixture.mjs';
import {
  PORT_NAME, MAX_SITES, daysUntil, normalizeView, organatoState, parseDue, relativeDay, requestView, safeUrl, toAddress, urgency,
} from '../../features/ai/extension/newtab.js';

const dir = new URL('../../features/ai/extension/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');

test('new tab files never parse HTML from strings or load remote resources', () => {
  for (const name of ['newtab.html', 'newtab.css', 'newtab.js']) {
    // This exact anchor navigates only when the user activates it.
    const source = read(name).replace(/<a class="organato-open" href="https:\/\/organato\.vercel\.app" rel="noreferrer">/, '<a>');
    assert.doesNotMatch(source, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/, name);
    assert.doesNotMatch(source, /@import|@font-face|url\(\s*['"]?https?:/i, name);
    const remote = [...source.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((match) => match[0]).filter((url) => url !== 'http://www.w3.org/2000/svg');
    assert.deepEqual(remote, [], `${name} references remote URLs`);
  }
  const html = read('newtab.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, 'no inline scripts');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /\sstyle=/i, 'no inline styles');
  assert.match(html, /<script type="module" src="newtab\.js"><\/script>/);
  assert.match(html, /href="workspace\.html#\/settings"/);
  assert.match(html, /<a class="organato-open" href="https:\/\/organato\.vercel\.app" rel="noreferrer">Open Organato<\/a>/);
});

test('tone tokens stay identical to the workspace palette', () => {
  const tokens = (source) => Object.fromEntries([...source.matchAll(/^(\[data-scheme="dark"\]\s*)?(?:\[data-scheme="dark"\])?\[data-tone="(\w+)"\][^{]*\{([^}]*)\}/gm)]
    .map((match) => [`${match[0].includes('dark') ? 'dark' : 'light'}:${match[2]}`, match[3].replace(/\s+/g, ' ').trim()]));
  const workspace = tokens(read('workspace.css'));
  const newtab = tokens(read('newtab.css'));
  assert.equal(Object.keys(newtab).length, 12);
  assert.deepEqual(newtab, workspace);
});

test('only http(s) URLs survive', () => {
  assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeUrl('http://localhost:3000'), 'http://localhost:3000/');
  for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'chrome://settings', 'file:///etc/hosts', 'not a url', '', null, 42]) {
    assert.equal(safeUrl(bad), null, String(bad));
  }
});

test('the fallback address check accepts international and fully qualified hosts', () => {
  assert.equal(toAddress('bücher.example'), 'https://xn--bcher-kva.example/');
  assert.equal(toAddress('例え.テスト'), 'https://xn--r8jz45g.xn--zckzah/');
  assert.equal(toAddress('xn--r8jz45g.xn--zckzah/a'), 'https://xn--r8jz45g.xn--zckzah/a');
  assert.equal(toAddress('example.com./path'), 'https://example.com./path');
  for (const text of ['example', '3.14', 'version 1.2', 'a..b', '-a.com', 'é', 'javascript:alert(1)']) assert.equal(toAddress(text), null, text);
});

test('normalizeView drops unsafe and duplicate sites and caps the row', () => {
  const topSites = [
    { title: '  Docs  ', url: 'https://docs.example.com/' },
    { title: 'Again', url: 'https://docs.example.com/' },
    { title: 'Bad', url: 'javascript:alert(1)' },
    { url: 'https://www.news.example.org/today' },
    ...Array.from({ length: 12 }, (_, i) => ({ title: `Site ${i}`, url: `https://s${i}.example.com/` })),
  ];
  const view = normalizeView({ topSites });
  assert.equal(view.topSites.length, MAX_SITES);
  assert.deepEqual(view.topSites.slice(0, 2), [
    { url: 'https://docs.example.com/', title: 'Docs' },
    { url: 'https://www.news.example.org/today', title: 'news.example.org' },
  ]);
});

test('normalizeView keeps Organato enabled by default and sorts by due date', () => {
  const view = normalizeView({ organato: {
    connected: true,
    assignments: [
      { id: 'b', title: 'Later', dueAt: '2026-11-10T09:00:00Z' },
      { id: 'x', title: '   ' },
      { id: 'a', title: 'Sooner <img src=x>', dueAt: '2026-11-01', subject: 'Biology', url: 'javascript:void 0' },
      'nonsense',
    ],
    todos: [{ title: 'Undated' }, { title: 'Dated', dueAt: '2026-10-30' }],
  } });
  assert.equal(view.organato.enabled, true);
  assert.deepEqual(view.organato.upcoming.map((item) => item.title), ['Sooner <img src=x>', 'Later']);
  assert.equal(view.organato.upcoming[0].url, null);
  assert.equal(view.organato.upcoming[0].allDay, true);
  assert.equal(view.organato.upcoming[0].exam, false);
  assert.deepEqual(view.organato.todos.map((item) => item.title), ['Dated', 'Undated']);
  assert.equal('exams' in view.organato || 'assignments' in view.organato, false);
  assert.deepEqual(normalizeView(null).topSites, []);
  assert.deepEqual(normalizeView(null).organato.upcoming, []);
});

test('an item classified as both exam and assignment shows once in Upcoming', () => {
  const both = { id: 'w1', kind: 'work', classification: 'both', title: 'Midterm project', dueAt: '2026-11-02' };
  const view = normalizeView({ organato: {
    connected: true,
    exams: [{ id: 'w2', kind: 'work', classification: 'checkpoint', title: 'Quiz 4', dueAt: '2026-11-05T09:00:00Z' }, both],
    assignments: [both, { id: 'w3', kind: 'work', classification: 'assignment', title: 'Essay', dueAt: '2026-10-31' }, { ...both }],
  } });
  assert.deepEqual(view.organato.upcoming.map((item) => item.id), ['w3', 'w1', 'w2']);
  assert.deepEqual(view.organato.upcoming.map((item) => item.exam), [false, true, true]);
  // Numeric IDs are stable too.
  const numeric = normalizeView({ organato: { exams: [{ id: 7, title: 'A' }], assignments: [{ id: '7', title: 'A' }] } });
  assert.equal(numeric.organato.upcoming.length, 1);
});

test('to-dos stay in To-dos and never repeat in Upcoming', () => {
  const todo = { id: 't1', kind: 'todo', classification: 'checkpoint', title: 'Revise flashcards', dueAt: '2026-10-30' };
  const view = normalizeView({ organato: {
    connected: true,
    // The background's exam filter does not check kind, so a to-do can arrive here.
    exams: [todo, { id: 't9', kind: 'todo', classification: 'checkpoint', title: 'To-do past the cap', dueAt: '2026-11-08' }],
    assignments: [{ id: 't1', title: 'Revise flashcards', dueAt: '2026-10-30' }, { id: 'w1', kind: 'work', title: 'Essay', dueAt: '2026-11-01' }],
    todos: [todo, { ...todo }],
  } });
  assert.deepEqual(view.organato.upcoming.map((item) => item.id), ['w1']);
  assert.deepEqual(view.organato.todos.map((item) => item.id), ['t1']);
});

test('different IDs are never merged, even with the same title', () => {
  const view = normalizeView({ organato: {
    connected: true,
    exams: [{ id: 'q1', title: 'Weekly quiz', dueAt: '2026-11-02', subject: 'Maths' }],
    assignments: [
      { id: 'q2', title: 'Weekly quiz', dueAt: '2026-11-09', subject: 'Maths' },
      { title: 'No ID', dueAt: '2026-11-03' },
      { title: 'No ID', dueAt: '2026-11-03' },
    ],
    todos: [{ id: 'q3', title: 'Weekly quiz' }],
  } });
  assert.deepEqual(view.organato.upcoming.map((item) => [item.id, item.title]), [['q1', 'Weekly quiz'], [null, 'No ID'], [null, 'No ID'], ['q2', 'Weekly quiz']]);
  assert.deepEqual(view.organato.todos.map((item) => item.id), ['q3']);
});

test('Upcoming is chronological across exams and assignments with local all-day dates', () => {
  const view = normalizeView({ organato: {
    connected: true,
    exams: [
      { id: 'e2', title: 'Final', dueAt: '2026-12-10T14:00:00' },
      { id: 'e1', title: 'Quiz', dueAt: '2026-11-01T08:30:00' },
      { id: 'e0', title: 'Undated exam' },
    ],
    assignments: [
      { id: 'a2', title: 'Lab', dueAt: '2026-11-01T23:59:00' },
      { id: 'a1', title: 'Reading', dueAt: '2026-11-01' },
      { id: 'a0', title: 'Overdue', dueAt: '2026-10-27' },
    ],
  } });
  assert.deepEqual(view.organato.upcoming.map((item) => item.id), ['a0', 'a1', 'e1', 'a2', 'e2', 'e0']);
  const reading = view.organato.upcoming[1];
  assert.deepEqual([reading.due.getDate(), reading.due.getHours(), reading.allDay], [1, 0, true]);
});

test('Organato retains only visible rows and counts all valid unique items', () => {
  const makeItems = (prefix) => Array.from({ length: 12 }, (_, i) => ({
    id: `${prefix}${i + 1}`, title: `${prefix} ${i + 1}`, dueAt: `2026-11-${String(i + 1).padStart(2, '0')}`,
  })).reverse();
  const exams = makeItems('exam');
  const todos = makeItems('todo');
  const { organato } = normalizeView({ organato: {
    exams, todos: [...todos, todos[0]],
    assignments: [
      { ...exams.at(-1), title: 'Duplicate exam' },
      { ...todos[0], dueAt: '2026-10-01' },
      { id: 'earliest', title: 'Earliest assignment', dueAt: '2026-10-31' },
      { id: 'invalid', title: ' ' },
    ],
  } });
  assert.deepEqual(organato.upcoming.map(item => item.id), ['earliest', 'exam1', 'exam2', 'exam3', 'exam4', 'exam5', 'exam6', 'exam7']);
  assert.equal(organato.upcoming[1].title, 'exam 1');
  assert.equal(organato.upcoming[1].exam, true);
  assert.deepEqual(organato.todos.map(item => item.id), ['todo1', 'todo2', 'todo3', 'todo4', 'todo5', 'todo6']);
  assert.deepEqual(organato.counts, { upcoming: 13, todos: 12 });

  const h = newtabRenderer();
  h.renderOrganato(h.root, organato);
  for (const [list, count, more] of [['upcoming', '13', 5], ['todos', '12', 6]]) {
    assert.equal(h.node(`[data-count="${list}"]`).textContent, count);
    assert.equal(h.node(`button[data-lane="${list}"] .lane-count`).textContent, count);
    assert.equal(h.node(`[data-list="${list}"]`).children.at(-1).textContent, `${more} more in Organato`);
  }
});

test('organatoState covers every state the section can show', () => {
  const base = normalizeView({ organato: {} }).organato;
  assert.equal(organatoState(null), 'unavailable');
  assert.equal(organatoState({ ...base, enabled: false }), 'disabled');
  assert.equal(organatoState(base), 'setup');
  assert.equal(organatoState({ ...base, connected: true }), 'ready');
  assert.equal(organatoState({ ...base, connected: true, error: 'Key rejected' }), 'error');
  assert.equal(organatoState({ ...base, connected: true, error: 'Timed out', upcoming: [{}] }), 'ready');
  assert.equal(organatoState({ ...base, connected: true, error: 'Timed out', todos: [{}] }), 'ready');
  // A stale refresh error with only duplicated items still keeps the last update.
  const stale = normalizeView({ organato: { connected: true, error: 'Timed out', exams: [{ id: 'x', title: 'X' }], assignments: [{ id: 'x', title: 'X' }] } }).organato;
  assert.equal(organatoState(stale), 'ready');
  assert.equal(stale.upcoming.length, 1);
});

test('date-only due values are local days and relative labels read plainly', () => {
  const due = parseDue('2026-10-30');
  assert.deepEqual([due.getFullYear(), due.getMonth(), due.getDate(), due.getHours()], [2026, 9, 30, 0]);
  assert.equal(parseDue('soon'), null);
  const now = new Date(2026, 9, 29, 23, 30);
  assert.equal(daysUntil(due, now), 1);
  assert.equal(daysUntil(new Date(2026, 9, 29, 0, 5), now), 0);
  assert.deepEqual([0, 1, -1, -3, 5].map(relativeDay), ['Today', 'Tomorrow', 'Due yesterday', '3 days overdue', 'In 5 days']);
  assert.deepEqual([null, -2, 0, 2, 9].map(urgency), ['none', 'overdue', 'today', 'soon', 'later']);
});

test('a saved empty list remains ready after a network error and bad timestamps are discarded', () => {
  const view = normalizeView({ organato: { connected: true, cached: true, error: 'fetch failed', syncedAt: '2026-11-11T00:00:00Z', exams: [], assignments: [], todos: [] } });
  assert.equal(organatoState(view.organato), 'ready');
  assert.equal(view.organato.syncedAt, '2026-11-11T00:00:00Z');
  assert.equal(normalizeView({ organato: { syncedAt: '<img onerror=alert(1)>' } }).organato.syncedAt, null);
});

function fakeApi(respond) {
  const sent = [];
  let disconnected = 0;
  return {
    sent,
    get disconnected() { return disconnected; },
    runtime: {
      connect({ name }) {
        const listeners = { message: [], disconnect: [] };
        return {
          name,
          onMessage: { addListener: (fn) => listeners.message.push(fn) },
          onDisconnect: { addListener: (fn) => listeners.disconnect.push(fn) },
          postMessage(message) {
            sent.push({ name, message });
            respond(message, {
              reply: (value) => setTimeout(() => listeners.message.forEach((fn) => fn(value)), 0),
              drop: () => setTimeout(() => listeners.disconnect.forEach((fn) => fn()), 0),
            });
          },
          disconnect() { disconnected += 1; },
        };
      },
    },
  };
}

test('requestView sends one view request on the breezer-newtab port and closes it', async () => {
  const api = fakeApi((message, port) => {
    port.reply({ type: 'view', id: 'someone-else', topSites: [] });
    port.reply({ type: 'view', id: message.id, topSites: [{ title: 'A', url: 'https://a.example/' }] });
  });
  const answer = await requestView(api, { refresh: true });
  assert.equal(api.sent.length, 1);
  assert.equal(api.sent[0].name, PORT_NAME);
  assert.equal(api.sent[0].message.type, 'view');
  assert.equal(api.sent[0].message.refresh, true);
  assert.equal(answer.topSites[0].url, 'https://a.example/');
  assert.equal(api.disconnected, 1);
});

test('requestView fails cleanly on disconnect, timeout or a missing runtime', async () => {
  await assert.rejects(requestView(fakeApi((_, port) => port.drop())), /closed the connection/);
  await assert.rejects(requestView(fakeApi(() => {}), { timeoutMs: 20 }), /too long/);
  await assert.rejects(requestView({}), /not available/);
});


test('main site rendering keeps two-character monograms and hostname labels', () => {
  const h = newtabRenderer();
  const sites = h.normalizeView({ topSites: [
    { title: 'Mail account', url: 'https://mail.example/' },
    { url: 'https://www.news.example/' },
  ] }).topSites;
  h.renderSites({}, h.root, sites);
  const [mail, news, add] = h.node('sites').children;
  assert.equal(mail.children[0].children[0].children[0].textContent, 'MA');
  assert.equal(news.children[0].children[0].children[0].textContent, 'NE');
  const name = news.children[0].children[1].children[0];
  assert.equal(name.textContent, 'news.example');
  assert.equal(name.classList.contains('hostname'), true);
  assert.equal(add.children[0].children[1].textContent, 'Add shortcut');
});

test('saved and stale data keep the main notice state and friendly 401 copy', () => {
  const h = newtabRenderer();
  const saved = h.normalizeView({ organato: { connected: true, cached: true, syncedAt: '2026-11-10T00:00:00Z' } }).organato;
  h.renderOrganato(h.root, saved);
  assert.equal(h.node('organato').dataset.state, 'ready');
  assert.equal(h.node('organato').dataset.stale, 'true');
  assert.match(h.node('organato-status').textContent, /Showing saved data from .*Refreshing/);
  h.renderOrganato(h.root, { ...saved, error: 'fetch failed' });
  assert.match(h.node('organato-status').textContent, /Could not refresh Organato/);
  for (const stale of [false, true]) {
    const denied = h.normalizeView({ organato: { connected: true, stale, error: 'Rejected (401)' } }).organato;
    h.renderOrganato(h.root, denied);
    assert.equal(h.node('organato').dataset.state, stale ? 'ready' : 'error');
    assert.match(h.node('organato-status').textContent, /The API key was rejected. Review it in Settings./);
    assert.doesNotMatch(h.node('organato-status').textContent, /401/);
  }
  h.renderOrganato(h.root, h.normalizeView({ organato: { connected: true } }).organato);
  assert.equal(h.node('organato').dataset.stale, 'false');
  assert.equal(h.node('organato-status').hidden, true);
});

test('shared browser fixture delivers local and general storage events in both tabs', async () => {
  const callbacks = new Map(), saved = new Map();
  const window = { addEventListener: (name, fn) => callbacks.set(name, fn) };
  runInNewContext(`(${installFixture.toString()})({view: {}})`, {
    window, structuredClone, location: { origin: 'https://fixture.invalid' },
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
  });
  const local = [], general = [];
  window.chrome.storage.local.onChanged.addListener((...args) => local.push(args));
  window.chrome.storage.onChanged.addListener((...args) => general.push(args));
  await window.chrome.storage.local.set({ test: 1 });
  callbacks.get('storage')({ key: 'shortcut-fixture', newValue: JSON.stringify({ test: 2 }) });
  assert.equal(local.length, 2);
  assert.equal(general.length, 2);
  assert.equal(local[0].length, 1, 'area-local listeners receive only changes');
  assert.equal(local[1][0].test.oldValue, 1);
  assert.equal(local[1][0].test.newValue, 2);
  assert.equal(general[1][1], 'local');
});
