import { after, afterEach } from 'node:test';

// Evidence captures are optional; pixel assertions call screenshot directly.
export async function captureScreenshot(target, options) {
  if (process.env.BREEZER_TEST_EVIDENCE === '1') return target.screenshot(options);
}

// Share the process while keeping cookies, storage, pages and routes isolated.
// Use only for sequential tests with identical launch options.
export function sharedBrowser(chromium, options) {
  let browser;
  afterEach(async () => {
    if (browser) await Promise.all(browser.contexts().map(context => context.close()));
  });
  after(async () => { await browser?.close(); });
  return async () => browser ??= await chromium.launch(options);
}
