import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenshot, chromium, evidenceDir, extensionRoot, serve } from './browser-test-utils.mjs';

test('reading tools in disposable Chromium with isolated content scripts', { skip: !chromium, timeout: 90000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-reading-'));
  const { base, close } = await serve({ handle(url, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Test</title>
      <style>body{background:white;margin:0}body.dark{background:#111;color:white}#offer{height:100px}</style>
      <aside id="offer">Promotion</aside><article><h1>A walk along the estuary</h1>
      <nav><p>Navigation</p></nav><p hidden>Secret</p><form><p>Private</p></form>
      ${'<p>The tide has turned. Along the bank, a line of silver marks the water’s edge.</p>'.repeat(90)}</article>`);
    return true;
  } });
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['reading-tools.js', 'reading-tools-content.js', 'reading-tools-access.html', 'reading-tools-access.js', 'translation-provider.js']) await copyFile(join(extensionRoot, file), join(folder, file));
  const { host_permissions, optional_host_permissions } = JSON.parse(await readFile(join(extensionRoot, 'manifest.json')));
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer reading fixture', version: '1.0', manifest_version: 3, incognito: 'not_allowed',
    permissions: ['activeTab', 'scripting', 'storage', 'tabs', 'contextMenus'], action: {}, host_permissions, optional_host_permissions,
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  // Substitute the native menu gesture and, for the final reload cases, the
  // all-sites permission decision. Chromium still limits actual automatic
  // injection to the production host permissions, all intercepted locally.
  await writeFile(join(folder, 'worker.js'), `
    import { registerReadingTools } from './reading-tools.js';
    chrome.action.onClicked.addListener(() => {});
    const permissions = {
      contains: query => globalThis.darkGrant && query.origins.length === 2
        ? Promise.resolve(true) : chrome.permissions.contains(query),
      onAdded: chrome.permissions.onAdded,
      onRemoved: { addListener(fn) { globalThis.revoke = fn; chrome.permissions.onRemoved.addListener(fn); } },
    };
    registerReadingTools({ permissions, runtime: chrome.runtime, storage: chrome.storage, scripting: chrome.scripting, tabs: chrome.tabs,
      contextMenus: { remove: chrome.contextMenus.remove, create: chrome.contextMenus.create,
        onClicked: { addListener(fn) { globalThis.clickMenu = fn; } } } });
  `);
  // Keep Chromium's changing user data outside the unpacked extension.
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder, '--enable-unsafe-extension-debugging'],
    viewport: { width: 850, height: 680 },
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const cdp = await context.browser().newBrowserCDPSession();
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(base);
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  const menu = async name => {
    // Trigger a real one-tab grant. A synthetic menu callback alone lacks activeTab.
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const { targetId } = targetInfos.find(info => info.url === page.url());
    await cdp.send('Extensions.triggerAction', { id, targetId });
    await worker.evaluate(async ([id, name]) => {
      const tab = await chrome.tabs.get(id);
      globalThis.clickMenu({ menuItemId: 'breezer-reading-' + name, pageUrl: tab.url }, tab);
    }, [tabId, name]);
    await page.waitForSelector('html > div', { state: 'attached' });
  };
  const inspect = (selector, index = null) => worker.evaluate(async ([tabId, selector, index]) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, args: [selector, index], func: (selector, index) => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('html > div'));
      const el = root.querySelector(selector);
      if (Number.isInteger(index)) {
        el.selectedIndex = index;
        el.dispatchEvent(new Event('change'));
      }
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return { text: el.innerText, checked: el.checked, size: style.fontSize, font: style.fontFamily, scroll: el.scrollTop, x: rect.x + 5, y: rect.y + 5 };
    } });
    return result;
  }, [tabId, selector, index]);
  const click = async selector => {
    const { x, y } = await inspect(selector);
    await page.mouse.click(x, y);
  };
  const registration = () => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts())[0]?.matches || []);
  const checkRegistration = async expected => {
    for (let i = 0; i < 50; i++) {
      if (JSON.stringify((await registration()).sort()) === JSON.stringify(expected)) return;
      await page.waitForTimeout(40);
    }
    assert.deepEqual(await registration(), expected);
  };
  const checkNight = active => page.waitForFunction(active => (getComputedStyle(document.documentElement).filter !== 'none') === active, active);
  await checkRegistration([]);
  await page.evaluate(() => { scrollTo(0, 550); window.original = document.querySelector('article'); });
  await menu('reader');
  const article = await inspect('article');
  assert.match(article.text, /A walk along the estuary/);
  assert.doesNotMatch(article.text, /Navigation|Private|Secret|Promotion/);
  assert.equal((await inspect('select:nth-of-type(2)')).text.split('px').length, 6);
  await captureScreenshot(page, { path: join(evidenceDir(), 'reading-tools.png') });
  for (const [i, size] of [16, 18, 21, 24, 28].entries()) {
    await inspect('select:nth-of-type(2)', i);
    assert.equal((await inspect('article')).size, size + 'px');
  }
  for (const [i, font] of [/Georgia/, /system-ui/, /monospace/].entries()) {
    await inspect('select', i);
    assert.match((await inspect('article')).font, font);
  }
  await inspect('select', 1);
  await inspect('select:nth-of-type(2)', 1);
  assert.equal((await inspect('article')).size, '18px');
  assert.match((await inspect('article')).font, /system-ui/);
  await page.mouse.move(350, 400);
  await page.mouse.wheel(0, 900);
  for (let i = 0; i < 30 && !(await inspect('dialog')).scroll; i++) await page.waitForTimeout(40);
  assert.ok((await inspect('dialog')).scroll > 0, 'wheel scrolled the reader');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => scrollY === 550 && window.original === document.querySelector('article')), true);
  await page.evaluate(() => {
    document.head.insertAdjacentHTML('beforeend', '<base href="/docs/topic/">');
    document.querySelector('article').innerHTML = `
      <h1 id="title">A <em>short</em> guide</h1>
      <h3 class="section">Steps</h3>
      <ol start="3"><li>First <strong style="color:red">step</strong>
        <ul><li><p>Nested <i>detail</i></p></li></ul></li><li>Next</li></ol>
      <blockquote><p><b>Read</b> <a href="../guide?q=1#part" target="_blank"
        onclick="window.clicked=true" ping="/ping" download>more</a><br>
        <a href="https://example.org/">Reference</a></p></blockquote>
      <p><a href="java&#10;script:alert(1)">Unsafe</a> <a href="data:text/html,test">Data</a>
        <a href="file:///tmp/test">File</a> <a href="mailto:test@example.org">Mail</a>
        <span style="display:none">Secret</span><span aria-hidden="true">Private</span>
        <input value="Private"><button>Private</button><span contenteditable>Private</span>
        <script>Secret</script><style>/* Secret */</style><svg><text>Secret</text></svg>
        <img src="/probe" alt="Secret"><span>&lt;img src=/probe&gt;</span></p>`;
    document.querySelector('article a').addEventListener('click', () => { window.clicked = true; });
  });
  await page.waitForFunction(() => document.querySelector('article img').complete);
  const requests = [];
  const recordRequest = request => requests.push(request.url());
  page.on('request', recordRequest);
  await menu('reader');
  const structure = await worker.evaluate(async tabId => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
      const article = chrome.dom.openOrClosedShadowRoot(document.querySelector('html > div')).querySelector('article');
      const link = article.querySelector('a');
      link.addEventListener('click', event => event.preventDefault(), { once: true });
      link.click();
      return Array.from(article.querySelectorAll('*'), el => [el.localName, Object.fromEntries(
        Array.from(el.attributes, attr => [attr.name, attr.value]))]);
    } });
    return result;
  }, tabId);
  assert.deepEqual(structure.map(([tag]) => tag).join(' '),
    'small h1 em h3 ol li strong ul li p i li blockquote p b a br a p');
  assert.deepEqual(structure.filter(([, attrs]) => Object.keys(attrs).length), [
    ['a', { href: base + '/docs/guide?q=1#part', rel: 'noopener noreferrer', target: '_self' }],
    ['a', { href: 'https://example.org/', rel: 'noopener noreferrer', target: '_self' }],
  ]);
  const prose = (await inspect('article')).text;
  assert.match(prose, /Unsafe Data File Mail/);
  assert.match(prose, /<img src=\/probe>/);
  assert.doesNotMatch(prose, /Secret|Private/);
  assert.equal((await inspect('ol > li > ul > li > p > i')).text, 'detail');
  assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
  assert.deepEqual(requests, []);
  page.off('request', recordRequest);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    document.querySelector('article').innerHTML =
      'A bare introduction with <em>emphasis</em> and <a href="/chapter">a chapter</a>.<div>Second line</div>';
  });
  await menu('reader');
  assert.match((await inspect('article')).text, /A bare introduction with emphasis and a chapter\./);
  assert.equal((await inspect('article a')).text, 'a chapter');
  assert.equal((await inspect('article div')).text, 'Second line');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const article = document.querySelector('article');
    article.replaceChildren();
    const p = article.appendChild(document.createElement('p'));
    p.textContent = 'x'.repeat(1000000);
  });
  await menu('reader');
  assert.equal((await inspect('article p')).text.length, 200000);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const article = document.querySelector('article');
    article.innerHTML = '<p>Start</p>' + '<div>'.repeat(100) + '<p>Deep</p>' + '</div>'.repeat(100) +
      '<p>After depth limit</p>' + '<!--skip-->'.repeat(25000) + '<p>Beyond node limit</p>';
  });
  await menu('reader');
  const limited = (await inspect('article')).text;
  assert.match(limited, /After depth limit/);
  assert.doesNotMatch(limited, /Deep|Beyond node limit/);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.evaluate(() => scrollTo(0, 0));
  await menu('hide');
  await page.keyboard.press('Escape');
  await page.waitForSelector('html > div', { state: 'detached' });
  assert.equal(await page.locator('#offer').isVisible(), true);
  await menu('hide');
  let pendingPrompt = context.waitForEvent('page', { timeout: 4000 });
  await page.mouse.click(30, 60);
  await page.waitForSelector('#offer', { state: 'hidden' });
  const decline = async origins => {
    const prompt = await pendingPrompt;
    await prompt.waitForURL('chrome-extension://' + id + '/reading-tools-access.html#*');
    await prompt.locator('#allow').waitFor({ timeout: 4000 });
    // The browser's native permission dialog is outside Playwright. Substitute
    // its negative answer only, keeping all injection and grant checks real.
    await prompt.evaluate(() => {
      chrome.permissions.request = async request => { window.requested = request.origins; return false; };
    });
    await captureScreenshot(prompt, { path: join(evidenceDir(), 'reading-tools-access.png') });
    await prompt.click('#allow');
    assert.deepEqual(await prompt.evaluate(() => window.requested), origins);
    assert.match(await prompt.locator('[role=status]').innerText(), /declined/);
    // Back closes its own window synchronously. Playwright can lose the
    // target before its post-click acknowledgement arrives.
    const closed = prompt.waitForEvent('close');
    await prompt.click('#back', { noWaitAfter: true }).catch(error => {
      if (!prompt.isClosed() || !error.message.includes('Target page, context or browser has been closed')) throw error;
    });
    await closed;
    await page.bringToFront();
  };
  await decline(['http://127.0.0.1/*']);
  await checkRegistration([]);
  assert.deepEqual(await worker.evaluate(async () => (await chrome.permissions.getAll()).origins.sort()), host_permissions.sort());
  await page.reload();
  await page.waitForSelector('#offer');
  await menu('settings');
  await page.waitForSelector('#offer', { state: 'hidden' });
  await captureScreenshot(page, { path: join(evidenceDir(), 'reading-tools-settings.png') });
  pendingPrompt = context.waitForEvent('page', { timeout: 4000 });
  await click('section button:nth-of-type(2)');
  await decline(['http://127.0.0.1/*']);
  await click('section div button');
  await page.waitForSelector('#offer');
  await checkRegistration([]);
  pendingPrompt = context.waitForEvent('page', { timeout: 4000 });
  await click('input');
  await checkNight(true);
  await decline(['http://*/*', 'https://*/*']);
  await checkRegistration([]);
  await page.evaluate(() => document.body.classList.add('dark'));
  await checkNight(false);
  await page.evaluate(() => { document.body.style.background = 'oklch(22% 0.02 255)'; });
  await checkNight(false);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    document.body.style.background = 'transparent';
    document.documentElement.style.colorScheme = 'light dark';
  });
  await checkNight(false);
  await page.emulateMedia({ colorScheme: 'light' });
  await checkNight(true);
  await page.evaluate(() => {
    document.documentElement.style.colorScheme = '';
    document.body.style.background = '';
    document.body.classList.remove('dark');
  });
  await checkNight(true);
  await click('label:nth-of-type(2) input');
  await checkNight(false);
  await page.reload();
  await menu('settings');
  await checkNight(false);
  await click('label:nth-of-type(2) input');
  await checkNight(true);
  await page.reload();
  await checkNight(false);
  await menu('settings');
  await checkNight(true);
  await page.keyboard.press('Escape');
  await page.waitForSelector('html > div', { state: 'detached' });
  const canvasBrightness = async () => {
    const pixel = await page.screenshot({ clip: { x: 800, y: 30, width: 1, height: 1 } });
    return page.evaluate(async bytes => {
      const canvas = new OffscreenCanvas(1, 1).getContext('2d');
      canvas.drawImage(await createImageBitmap(new Blob([bytes], { type: 'image/png' })), 0, 0);
      return canvas.getImageData(0, 0, 1, 1).data[0];
    }, new Uint8Array(pixel));
  };
  assert.ok(await canvasBrightness() < 80, 'explicit white background is darkened');
  await page.evaluate(() => { document.body.style.background = 'transparent'; });
  assert.ok(await canvasBrightness() < 80, 'default canvas is darkened');
  await menu('reader');
  assert.equal((await inspect('article')).size, '18px');
  assert.match((await inspect('article')).font, /system-ui/);
  // A page can scroll under the modal, for example while loading more stories.
  await page.evaluate(() => scrollTo(0, 700));
  await click('button');
  await page.waitForSelector('html > div', { state: 'detached' });
  assert.equal(await page.evaluate(() => scrollY), 0, 'exit restores the original page offset');

  // Exercise real automatic injection using a production required origin.
  // Intercept every request locally so the test never visits Wikipedia.
  await menu('settings');
  await click('input');
  await checkNight(false);
  assert.deepEqual(await worker.evaluate(async () => (await chrome.permissions.getAll()).origins.sort()), host_permissions.sort());
  const fixture = 'https://en.wikipedia.org/reading-fixture';
  const other = 'https://commons.wikimedia.org/reading-fixture';
  await page.route('**/*', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><body style="background:${route.request().url().endsWith('/dark') ? 'oklch(20% 0 0)' : 'white'}">
      <aside id="offer" style="height:100px">Promotion</aside>`,
  }));
  await page.goto(fixture);
  pendingPrompt = context.waitForEvent('page', { timeout: 4000 });
  await menu('hide');
  await page.mouse.click(30, 60);
  await page.waitForSelector('#offer', { state: 'hidden' });
  const approval = await pendingPrompt;
  await approval.locator('#allow').waitFor();
  await checkRegistration([]);
  await approval.click('#allow');
  await page.bringToFront();
  await checkRegistration(['https://en.wikipedia.org/*']);
  await worker.evaluate(() => chrome.storage.local.set({ 'breezer-reading-dark': true }));
  await page.reload();
  await page.waitForSelector('#offer', { state: 'hidden' });
  await checkNight(false); // The site's hide grant cannot authorize automatic darkening.
  await page.goto(other);
  await menu('settings');
  assert.equal(await page.locator('#offer').isVisible(), true);
  assert.match((await inspect('section')).text, /No hidden elements/);
  await page.goto(fixture);
  await page.waitForSelector('#offer', { state: 'hidden' });
  await menu('settings');
  await click('section div button');
  await page.waitForSelector('#offer');
  await checkRegistration([]);
  await page.reload();
  await page.waitForSelector('#offer');
  await checkNight(false);

  await menu('settings');
  pendingPrompt = context.waitForEvent('page', { timeout: 4000 });
  await click('section button');
  const darkApproval = await pendingPrompt;
  await darkApproval.locator('#allow').waitFor();
  await darkApproval.evaluate(() => {
    chrome.permissions.request = async ({ origins }) => origins.join() === 'http://*/*,https://*/*';
  });
  await worker.evaluate(() => { globalThis.darkGrant = true; });
  await darkApproval.click('#allow');
  await page.bringToFront();
  await checkRegistration(['http://*/*', 'https://*/*']);
  await page.reload();
  await checkNight(true);
  await menu('settings');
  await click('label:nth-of-type(2) input');
  await checkNight(false);
  await page.reload();
  await page.waitForSelector('#offer');
  await checkNight(false);
  await page.goto(other);
  await checkNight(true);
  await page.goto(other + '/dark');
  await page.reload();
  await checkNight(false);
  await page.evaluate(() => { document.body.style.background = 'white'; });
  await checkNight(true);
  await page.evaluate(() => { document.body.style.background = '#111'; });
  await checkNight(false);
  await page.goto(fixture);
  await menu('settings');
  assert.equal((await inspect('label:nth-of-type(2) input')).checked, true);
  await checkNight(false);
  await click('label:nth-of-type(2) input');
  await checkNight(true);
  await worker.evaluate(() => { globalThis.darkGrant = false; globalThis.revoke(); });
  await checkRegistration([]);
  await checkNight(false);
  await page.reload();
  await checkNight(false);
  assert.deepEqual(await worker.evaluate(async () => (await chrome.permissions.getAll()).origins.sort()), host_permissions.sort());
});
