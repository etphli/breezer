import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, extensionRoot, browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
test('opt in, add, import twice, join, dismiss one and disconnect in a narrow view', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 320, height: 760 }, timezoneId: 'UTC' });
  t.after(() => page.close());
  const errors = collectErrors(page);
  page.setDefaultTimeout(3500);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.clock.install({ time: new Date('2036-01-01T11:55:00Z') });
  await page.goto(await suite.base() + '/meeting-calendar.html');
  assert.equal(await page.isVisible('#editor'), false);
  await page.check('#enabled');
  await page.fill('#lead', '5');
  await page.fill('#title', 'Planning');
  await page.fill('#start', '2036-01-01T12:00');
  await page.fill('#url', 'https://call.example/review');
  await page.fill('#companion', 'https://docs.example/agenda');
  await page.click('#add button');
  await page.getByText('Open temporary group').waitFor();
  const tabsBefore = await page.evaluate(() => fx.tabs.length);
  for (let i = 0; i < 2; i++) {
    await page.setInputFiles('#file', { name: 'meetings.ics', mimeType: 'text/calendar',
      buffer: Buffer.from('BEGIN:VEVENT\nDTSTART:20360101T120000Z\nSUMMARY:Standup\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE:20360102T120000Z\nURL:https://standup.example/\nEND:VEVENT') });
    await page.getByText('Added ' + (2 - 2 * i) + '. Skipped ' + (2 * i) + '.', { exact: false }).waitFor();
  }
  assert.equal(await page.locator('article').count(), 3);
  assert.equal(await page.evaluate(() => fx.tabs.length), tabsBefore);
  assert.equal(await page.getByText('Open temporary group').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await captureScreenshot(page, { path: evidenceDir() + '/meeting-calendar.png', fullPage: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  const reminders = page.locator('#meeting-reminders');
  await reminders.getByText('Planning').waitFor();
  assert.equal(await reminders.getByText('In 5 min').count(), 2);
  await captureScreenshot(page, { path: evidenceDir() + '/meeting-sidebar.png' });
  await reminders.getByText('Join call.example').click();
  assert.equal(await page.evaluate(() => fx.tabs.at(-1).url), 'https://call.example/review');
  await reminders.getByText('Dismiss').first().click();
  await reminders.getByText('Planning').waitFor({ state: 'hidden' });
  await page.clock.fastForward(60000);
  await reminders.getByText('In 4 min').waitFor();
  await page.evaluate(() => chrome.storage.local.set({ 'meetingCalendar.v1': { enabled: false } }));
  await reminders.waitFor({ state: 'hidden' });
  await page.clock.fastForward(300000);
  assert.equal(await reminders.locator('div').count(), 0);
  assert.deepEqual(errors, []);
});

test('temporary Chromium group dissolves without interrupting video, kept group survives', { skip, timeout: 60000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-meetings-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const name of ['meeting-calendar.js', 'meeting-calendar.html', 'meeting-calendar-page.js', 'meeting-calendar-ics.js',
    'meeting-calendar.css', 'link-routing.css', 'workspace-store.js', 'workspace-recovery.js', 'workspace-sync-model.js']) {
    await copyFile(join(extensionRoot, name), join(folder, name));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer calendar fixture', version: '1.0', manifest_version: 3,
    permissions: ['storage', 'tabs', 'tabGroups'], background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), "import { registerMeetingCalendar } from './meeting-calendar.js'; registerMeetingCalendar(chrome);");
  // Keep Chromium's changing user data outside the unpacked extension.
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder, '--enable-unsafe-extension-debugging'],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  await context.route('https://meeting.example/**', route => route.fulfill({ contentType: 'text/html',
    body: `<video muted autoplay></video><script>
      const video = document.querySelector('video'), canvas = document.createElement('canvas');
      video.srcObject = canvas.captureStream();
      setInterval(() => canvas.getContext('2d').fillRect(0,0,300,150), 50);
    </script>` }));
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  await page.goto('chrome-extension://' + id + '/meeting-calendar.html');
  await page.evaluate(() => chrome.storage.local.set({ 'meetingCalendar.v1': { enabled: true, events: [{
    title: 'Review', start: Date.now() + 60000, url: 'https://meeting.example/call', companion: 'https://meeting.example/notes',
  }] } }));
  for (const temporary of [true, false]) {
    // The two pages can attach in either order. Match the committed call
    // document, never whichever popup Chromium reports first.
    const opened = context.waitForEvent('page', { timeout: 8000, predicate: async candidate => {
      await candidate.waitForURL(/^https:\/\/meeting\.example\/(call|notes)$/, { timeout: 7000 });
      return candidate.url() === 'https://meeting.example/call';
    } });
    await page.getByText(temporary ? 'Open temporary group' : 'Open and keep group').click();
    await page.waitForFunction(async () => (await chrome.tabGroups.query({ title: 'Review' })).length === 1);
    const [call, companion] = await page.evaluate(async () => {
      const [group] = await chrome.tabGroups.query({ title: 'Review' });
      return chrome.tabs.query({ groupId: group.id });
    });
    const player = await opened;
    assert.equal(player.url(), 'https://meeting.example/call');
    await player.waitForFunction(() => video.currentTime > 0 && !video.paused);
    const before = await player.evaluate(() => video.currentTime);
    await page.evaluate(id => chrome.tabs.remove(id), companion.id);
    if (temporary) await page.waitForFunction(async id => (await chrome.tabs.get(id)).groupId === -1, call.id);
    await player.waitForFunction(before => !video.paused && video.currentTime > before + 0.2, before);
    assert.equal(await page.evaluate(async id => (await chrome.tabs.get(id)).groupId, call.id), temporary ? -1 : call.groupId);
    await player.close();
  }
});

test('all-day entries appear only in the agenda alongside recurring meetings', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ timezoneId: 'America/New_York' });
  t.after(() => page.close());
  const errors = collectErrors(page);
  page.setDefaultTimeout(3500);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.clock.install({ time: new Date('2024-03-10T12:55:00Z') });
  await page.goto(await suite.base() + '/meeting-calendar.html');
  await page.check('#enabled');
  const buffer = Buffer.from([
    'BEGIN:VEVENT', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20240310', 'URL:https://example.org/', 'END:VEVENT',
    'BEGIN:VEVENT', 'SUMMARY:Check-in', 'DTSTART;TZID=America/New_York:20240303T090000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,SU;COUNT=4', 'EXDATE:20240311T130000Z', 'END:VEVENT',
  ].join('\r\n'));
  for (const added of [2, 0]) {
    await page.setInputFiles('#file', { name: 'dates.ics', mimeType: 'text/calendar', buffer });
    await page.getByText('Added ' + added + '. Skipped ' + (2 - added) + '.').waitFor();
  }
  const holiday = page.locator('article').filter({ hasText: 'Holiday' });
  assert.match(await holiday.locator('time').textContent(), /All day/);
  assert.equal(await holiday.locator('time').getAttribute('datetime'), '2024-03-10');
  assert.deepEqual(await holiday.locator('button').allTextContents(), ['Remove']);
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('#meeting-reminders').getByText('Check-in').waitFor();
  assert.equal(await page.locator('#meeting-reminders div').count(), 1);
  assert.deepEqual(errors, []);
});
