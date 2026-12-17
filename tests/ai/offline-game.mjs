// Shared by the native retry check and standalone game test.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export async function playFieldGuide(page) {
  const game = page.locator('#field-guide');
  const birds = game.getByRole('group', { name: 'Birds' });
  const backdrop = () => birds.locator(':scope > canvas').evaluate(node => node.toDataURL());
  const scenes = new Set();
  for (let round = 1; round <= 4; ++round) {
    assert.match(await game.getByRole('heading').innerText(), new RegExp(round + ' of 4$'));
    const label = (await game.locator('#field-guide-clue').innerText())
      .replace(/^Find this bird\. /, '').replace(/\.$/, '');
    const choices = birds.getByRole('button');
    const labels = await choices.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
    assert.equal(new Set(labels).size, 12);
    assert.equal(labels.length, 12);
    const correct = birds.getByRole('button', { name: label, exact: true });
    assert.equal(await correct.count(), 1);
    const miss = choices.nth(labels.findIndex(value => value !== label));
    await miss.click();
    assert.match(await game.getByRole('status').innerText(), /Keep looking/);
    if (round === 1) {
      const light = await backdrop();
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await page.waitForFunction(before =>
        document.querySelector('.bird-habitat > canvas').toDataURL() !== before, light);
      assert.equal(await miss.getAttribute('aria-disabled'), 'true');
      assert.equal(await correct.locator('canvas').evaluate(node =>
        getComputedStyle(node).transitionDuration), '0s');
    }
    scenes.add(await backdrop());
    await correct.focus();
    await page.keyboard.press(round % 2 ? 'Enter' : 'Space');
    const next = game.getByRole('button', { name: round === 4 ? 'Play again' : 'Next scene' });
    assert.ok(await next.evaluate(node => node === document.activeElement));
    assert.equal(await birds.locator('button:disabled').count(), 12);
    await page.keyboard.press('Enter');
    assert.ok(await game.getByRole('heading').evaluate(node => node === document.activeElement));
  }
  assert.equal(scenes.size, 4);
  assert.match(await game.getByRole('heading').innerText(), /1 of 4$/);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = name => readFile(new URL('../../features/offline-retry/' + name, import.meta.url), 'utf8');
  const game = stripTypeScriptTypes(await source('field-guide.ts'));
  const css = (await source('net-error.patch')).split('+++ b/components/neterror/resources/neterror.css')[1]
    .split('\n').filter(line => line.startsWith('+')).map(line => line.slice(1)).join('\n');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    for (const width of [320, 900]) {
      const page = await browser.newPage({ viewport: { width, height: 720 }, colorScheme: 'light', offline: true });
      page.setDefaultTimeout(4000);
      await page.setContent(`<meta name="color-scheme" content="light dark"><style>${css}
        #field-guide { max-width: 600px; margin: 24px; }</style><section id="field-guide"></section>`);
      await page.addScriptTag({ type: 'module', content: game + '\nmountFieldGuide(document.querySelector("#field-guide"));' });
      await playFieldGuide(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.close();
    }
    console.log('PASS: offline bird spotting, four scenes, replay, keyboard, theme and reduced motion');
  } finally {
    await browser.close();
  }
}
