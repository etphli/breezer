// A separate native workload for benchmark_desktop.mjs --pinned-tabs.
// Only the temporary Breezer profile has these pins. No public sites are used.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { until } from './benchmark_browsers.mjs';

const pages = ['Inbox', 'Calendar', 'Revised'];
export function pinnedPage(path) {
  const title = pages.find(name => path === '/' + name);
  return title ? '<!doctype html><title>' + title + '</title><p>Breezer</p>' : '';
}

// Runs inside the native sidebar's document. The destination must update
// both its active state and accessible selection on every switch.
async function measureSwitches(tabs) {
  const spaces = document.getElementById('spaces');
  let mutations = 0;
  const observer = new MutationObserver(records => { mutations += records.length; });
  observer.observe(spaces, { attributes: true, subtree: true });
  const samples = [];
  try {
    for (let i = 0; i < 40; i++) {
      const { id, name } = tabs[i % 2];
      const row = [...document.querySelectorAll('#pinned .row')].find(node => node.title === name);
      if (!row || row.classList.contains('active')) throw Error('Missing or already active pin');
      let start;
      const changed = new Promise((resolve, reject) => {
        const watch = new MutationObserver(() => {
          if (!row.classList.contains('active') || row.getAttribute('aria-selected') !== 'true') return;
          resolve(performance.now() - start);
          watch.disconnect();
          clearTimeout(timer);
        });
        const timer = setTimeout(() => {
          watch.disconnect();
          reject(Error('Pin activation timed out'));
        }, 2000);
        watch.observe(row, { attributes: true });
      });
      start = performance.now();
      const [tab, elapsed] = await Promise.all([chrome.tabs.update(id, { active: true }), changed]);
      if (!tab.active || !tab.pinned || tab.id !== id) throw Error('Unexpected tab state');
      samples.push(elapsed);
      // Vary the interval instead of sampling the same part of a 60 Hz frame.
      await new Promise(done => setTimeout(done, 70 + (i * 17) % 61));
    }
  } finally {
    observer.disconnect();
  }
  return { samples, mutations };
}

export async function samplePinnedTabs(cdp, url) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sidebar = targetInfos.find(t => t.url.startsWith(
    'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/workspace.html#/sidebar?w='));
  assert.ok(sidebar, 'No native Breezer sidebar');
  const session = await cdp.attach(sidebar.targetId);
  const evaluate = expression => cdp.evaluate(session, expression);
  const wait = condition => until(condition, () => evaluate(condition), 7000);
  await wait('!!document.querySelector("#sidebar:not([hidden])")');
  const tabs = [];
  for (const name of pages.slice(0, 2)) {
    const id = await evaluate(`chrome.tabs.create({url:'${url}/${name}',active:true}).then(t => t.id)`);
    tabs.push({ id, name });
    const row = `document.querySelector('#today [data-key="t:${id}"]')`;
    await wait(`${row}?.title === '${name}'`);
    await evaluate(`${row}.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}))`);
    const pin = `[...document.querySelectorAll('#menu [role^="menuitem"]')].find(item => item.textContent.trim()==='Pin tab')`;
    await wait(`!!${pin}`);
    await evaluate(`${pin}.click()`);
    await wait(`chrome.tabs.get(${id}).then(t => t.pinned &&
      [...document.querySelectorAll('#pinned .row')].some(node => node.title === t.title))`);
  }
  await sleep(600);
  const keys = "[...document.querySelectorAll('#pinned .row')].map(row => row.dataset.key)";
  const saved = await evaluate(keys);
  assert.equal(saved.length, 2);
  const result = await evaluate(`(${measureSwitches})(${JSON.stringify(tabs)})`);
  assert.equal(result.samples.length, 40);
  await evaluate(`chrome.tabs.update(${tabs[1].id}, {url:'${url}/Revised'})`);
  await wait("document.querySelector('#pinned .row.active')?.title === 'Revised'");
  await sleep(300);
  assert.deepEqual(await evaluate(keys), saved);
  assert.equal(await evaluate('chrome.tabs.query({pinned:true}).then(tabs => tabs.length)'), 2);
  return { pinnedTabs: result };
}
