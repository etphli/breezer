import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, skip, evidenceDir, captureScreenshot } from './browser-test-utils.mjs';
import { allowedTools, validateChat, validateTool } from '../../features/ai/host/protocol.mjs';

test('ordinary search and temporary browser sessions in both chat layouts', { skip, timeout: 60000 }, async t => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<title>${req.url === '/' ? 'Central' : 'West'} Library</title><style>body{font:24px system-ui;margin:6%;color:#153c4c}
      button,input{display:block;margin-top:24px;font:inherit;padding:12px}
      button{background:#17546b;color:white;border:none;border-radius:8px}</style>
      City Library<h1>Opening hours</h1><p>Weekdays · 9 am to 6 pm</p>
      <button onclick="this.textContent=event.isTrusted?'Open today':'Failed'">Check availability</button>
      <input type="password" value="sensitive"></input>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', executablePath, headless: true,
    args: ['--disable-extensions-except=' + extensionRoot, '--load-extension=' + extensionRoot] });
  t.after(() => ctx.close());
  ctx.setDefaultTimeout(7000);
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const base = new URL('.', worker.url()).href;
  // Fake only the provider port and public index. Run the shipped service
  // worker, panel, sidebar, debugger and tab lifecycle in a real profile.
  await worker.evaluate(() => {
    const domains = ['docs', 'support', 'github', 'developer', 'news', 'guide', 'wiki', 'docs'];
    const html = domains.map((domain, i) =>
      `<div data-type="web"><a class="l1" href="https://${domain}.test/cli/${i}"><div class="title">CLI commands</div></a><div class="content primary">Authentication guide</div></div>`).join('');
    globalThis.fetch = async url => new Response(url.origin === 'https://search.brave.com' ? html : '');
    chrome.runtime.connectNative = () => {
      let emit;
      return {
        onMessage: { addListener(fn) { emit = fn; } }, onDisconnect: { addListener() {} }, disconnect() {},
        postMessage(message) {
          if (message.type === 'init') emit({ type: 'status', providers: [{ id: 'codex', available: true, authenticated: true,
            defaultModel: 'gpt-fixture', models: [{ id: 'gpt-fixture', label: 'Test provider', reasoningEfforts: [] }] }] });
          if (message.type === 'chat') {
            globalThis.request = message;
            globalThis.reply = event => emit({ id: message.id, ...event });
          }
          if (message.type === 'toolResult') globalThis.resolveTool(message);
        },
      };
    };
  });
  const sidebar = await ctx.newPage();
  await sidebar.setViewportSize({ width: 312, height: 790 });
  await sidebar.goto(base + 'workspace.html');
  const chat = await ctx.newPage();
  chat.on('pageerror', error => t.diagnostic(error.message));
  const send = async text => {
    await worker.evaluate(() => { globalThis.request = null; });
    await chat.locator('#prompt').fill(text);
    await chat.locator('#send').click();
    await chat.waitForFunction(() => document.querySelector('#send').dataset.running === 'true');
    for (let i = 0; i < 100; i++) {
      const request = await worker.evaluate(() => globalThis.request);
      if (request) return allowedTools(validateChat(request));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(await chat.locator('body').innerText());
  };
  const call = async (tools, name, args) => {
    validateTool(name, args, tools);
    const response = await worker.evaluate(({ name, args }) => new Promise(resolve => {
      globalThis.resolveTool = resolve;
      globalThis.reply({ type: 'tool', requestId: crypto.randomUUID(), name, args });
    }), { name, args });
    assert.equal(response.error, undefined);
    assert.notEqual(response.result?.ok, false, JSON.stringify(response.result));
    return response.result;
  };
  const complete = () => worker.evaluate(() => {
    globalThis.reply({ type: 'delta', text: 'Checked.' });
    globalThis.reply({ type: 'complete' });
  });
  for (const full of [true, false]) {
    const view = full ? 'full' : 'sidebar';
    await chat.setViewportSize({ width: full ? 1080 : 360, height: 790 });
    await chat.emulateMedia({ colorScheme: full ? 'dark' : 'light' });
    await chat.goto(base + 'panel.html' + (full ? '?view=chat' : ''));
    await chat.bringToFront();
    await chat.locator('.panel[data-account-state=ready]').waitFor();
    await captureScreenshot(chat, { path: join(evidenceDir(), view + '-empty.png') });
    const ordinary = await send('what is the antigravity cli login command');
    assert.ok(ordinary.every(tool => !tool.name.startsWith('agent_')));
    await call(ordinary, 'web_search', { query: 'Antigravity CLI login command' });
    await chat.locator('#search-progress summary').getByText('Searching 7 sites…').waitFor();
    await chat.locator('#search-progress summary').click();
    await chat.locator('#search-progress .site-list').getByText('docs.test').waitFor();
    assert.equal(await chat.locator('#search-progress .site-list bdi').count(), 7);
    assert.equal(await chat.locator('#search-progress .site-logo').count(), 5);
    assert.equal(await chat.locator('.message.assistant #search-progress').count(), 1);
    await captureScreenshot(chat, { path: join(evidenceDir(), view + '-search.png') });
    await complete();
    await chat.locator('#search-progress').waitFor({ state: 'hidden' });
    await chat.bringToFront();
    await chat.locator('#browser-task-open').click();
    const menu = chat.getByRole('dialog', { name: 'Browser tools' });
    const autoSearch = menu.getByRole('switch', { name: 'Search the web when needed' });
    assert.equal(await autoSearch.isChecked(), true);
    assert.ok((await autoSearch.boundingBox()).width <= 44, 'the switch fits beside its label');
    assert.equal(await menu.evaluate(el => el.scrollWidth === el.clientWidth), true);
    await captureScreenshot(chat, { settle: 160, path: join(evidenceDir(), view + '-tools.png') });
    await autoSearch.focus();
    await chat.keyboard.press('Space');
    assert.equal(await autoSearch.isChecked(), false);
    await chat.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await chat.locator('#browser-task-open').evaluate(el => el === document.activeElement), true);
    await chat.locator('#browser-task-open').click();
    assert.equal(await autoSearch.isChecked(), false);
    await chat.locator('#browser-task-close').click();
    assert.ok(!(await send('Check the release notes')).some(tool => tool.name === 'web_search'));
    await complete();
    await chat.locator('#browser-task-open').click();
    await chat.locator('#auto-search').check();
    await chat.locator('[data-browser-task=agent]').click();
    const tools = await send('Check today’s library hours in two tabs');
    assert.ok(tools.every(tool => tool.name.startsWith('agent_')));
    const first = await call(tools, 'agent_new_tab', { url });
    assert.doesNotMatch(first.text, /sensitive/);
    await chat.locator('#preview-frame').waitFor();
    const image = await chat.locator('#preview-frame').getAttribute('src');
    assert.match(image, /^data:image\/jpeg;base64,/);
    const second = await call(tools, 'agent_new_tab', { url: url + '/second' });
    await chat.locator('#browser-preview .site-list bdi').nth(1).waitFor();
    const ref = first.text.match(/"Check availability" \[(ref_\d+)\]/)[1];
    const clicked = await call(tools, 'agent_click', { tab: first.tab_id, ref });
    assert.match(clicked.text, /Open today/);
    await chat.locator('#browser-preview .site-list bdi:first-child[aria-current]').waitFor();
    await chat.waitForFunction(old => document.querySelector('#preview-frame').src !== old, image);
    await captureScreenshot(chat, { path: join(evidenceDir(), view + '-browser.png') });
    await sidebar.locator('#today .agent-folder .folder-children .row').nth(1).waitFor({ state: 'attached' });
    const folder = sidebar.locator('#today .agent-folder');
    assert.equal(await folder.locator('.folder-row .title').innerText(), 'Breezer AI');
    await folder.locator('.folder-row').evaluate(button => button.click());
    assert.equal(await folder.locator('.folder-children').isHidden(), true);
    await folder.locator('.folder-row').evaluate(button => button.click());
    await captureScreenshot(folder, { path: join(evidenceDir(), view + '-folder.png') });
    await call(tools, 'agent_switch_tab', { tab: second.tab_id });
    await chat.locator('#browser-preview .site-list bdi:last-child[aria-current]').waitFor();
    assert.doesNotMatch((await call(tools, 'agent_read_page', { full: true })).text, /Open today/);
    assert.equal((await call(tools, 'agent_tabs', {})).data.tabs.length, 2);
    const owned = ctx.pages().filter(page => page.url().startsWith(url));
    assert.equal(owned.length, 2);
    const closing = Promise.all(owned.map(page => page.waitForEvent('close')));
    if (full) await complete();
    else await chat.locator('#send').click();
    await closing;
    await chat.locator('#browser-preview').waitFor({ state: 'hidden' });
    await folder.waitFor({ state: 'detached' });
    assert.equal(await chat.locator('#preview-frame').getAttribute('src'), null);
    assert.ok(!chat.isClosed() && !sidebar.isClosed());
  }
});
