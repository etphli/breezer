import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { ClaudeProvider, claudeSafeArgs } from '../../features/ai/host/claude.mjs';
import { CodexProvider, verifyCodexTools } from '../../features/ai/host/codex.mjs';
import { HostController } from '../../features/ai/host/controller.mjs';
import { allowedTools, browserAccess, browserTools, promptText, validateChat } from '../../features/ai/host/protocol.mjs';
import { detectBrowserTask } from '../../features/ai/extension/browser-task-intent.js';
import { readableSourceURL, SEARCH_KEY, searchPublicWeb } from '../../features/ai/extension/assistant-search.js';
import { installBackground } from '../../features/ai/extension/background.js';
import { fakeChrome, panel, tick } from './browser-api-fixture.mjs';

const url = 'https://duckduckgo.com/?q=' + encodeURIComponent('lisbon tower hours & "tickets"');
const results = { url: 'https://duckduckgo.com/', title: 'Results', text: 'Untrusted result text' };
const publicResults = `<div class="snippet" data-type="web">
  <a class="l1 result" href="/go/v1/tower123"><cite>https://public.test <span>› tower</span></cite>
  <div class="title search-snippet-title">Tower &amp; garden</div></a>
  <div class="generic-snippet"><div class="content primary">Open <strong>9 to 5</strong>. &#169; Public test</div></div>
</div><div data-type="web"><a href="javascript:alert(1)" class="l1"><div class="title">Invalid</div></a></div>`;
const photo = {
  title: 'File:Tower_view.jpg', index: 1, imageinfo: [{
    thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Tower_view.jpg/960px-Tower_view.jpg?utm_source=commons.wikimedia.org',
    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Tower_view.jpg', thumbmime: 'image/jpeg',
  }],
};

function ready(provider) {
  provider.models = [{ id: 'fixture', reasoningEfforts: [] }];
  provider.status = { available: true };
  provider.authenticated = true;
  provider.discover = async () => provider.status;
  return provider;
}

function codexFixture(seen) {
  const provider = ready(new CodexProvider());
  provider.isolate = async () => ({ cleanup: async () => {} });
  provider.preflight = async () => {};
  provider.start = async () => {
    const rpc = new EventEmitter();
    rpc.request = async (method, params) => {
      if (method === 'turn/start') seen.push(JSON.stringify(params.input));
      if (method === 'thread/start') {
        assert.equal(params.config.web_search, 'disabled', 'provider-hosted search stays off');
        assert.ok(params.dynamicTools.some(tool => tool.name === 'browser_navigate'));
        return { thread: { id: 'search' } };
      }
      queueMicrotask(() => rpc.emit('message', { id: 4, method: 'item/tool/call', params: { tool: 'browser_navigate', arguments: { url } } }));
      return {};
    };
    rpc.send = message => {
      seen.push(JSON.stringify(message.result));
      rpc.emit('message', { method: 'item/agentMessage/delta', params: { delta: 'Found it.' } });
      rpc.emit('message', { method: 'turn/completed', params: { turn: { status: 'completed' } } });
    };
    rpc.close = async () => {};
    return rpc;
  };
  return provider;
}

function claudeFixture(seen) {
  return ready(new ClaudeProvider({ createProcess: (_binary, args) => {
    assert.deepEqual(args.slice(0, claudeSafeArgs.length), claudeSafeArgs, 'native tools stay off');
    const rpc = new EventEmitter();
    let round = 0;
    rpc.control = async () => ({});
    rpc.close = async () => {};
    rpc.send = message => {
      seen.push(JSON.stringify(message.message.content));
      round++;
      const output = round === 1 ? { text: 'Searching.', action: { name: 'browser_navigate', args: { url } } } : { text: 'Found it.', action: null };
      queueMicrotask(() => {
        rpc.emit('message', { type: 'system', subtype: 'init', tools: ['StructuredOutput'], mcp_servers: [] });
        rpc.emit('message', { type: 'result', subtype: 'success', structured_output: output });
      });
    };
    return rpc;
  } }));
}

for (const [id, fixture] of [['codex', codexFixture], ['claude', claudeFixture]]) {
  test(`${id} completes a requested search through the controlled browser tab`, { timeout: 5000 }, async () => {
    const seen = [], actions = [], replies = [];
    const host = new HostController([fixture(seen)], message => {
      if (message.type !== 'tool') { replies.push(message); return; }
      actions.push(message);
      void host.receive({ type: 'toolResult', id: message.id, requestId: message.requestId, result: results });
    });
    await host.receive({ type: 'chat', id: 'search', provider: id, model: 'fixture', message: 'Search the web for tower hours', control: true });
    assert.match(seen[0], /You can search the web with browser_navigate/, 'the turn tells the model how to search');
    assert.deepEqual(actions.map(({ name, args }) => ({ name, args })), [{ name: 'browser_navigate', args: { url } }]);
    assert.ok(seen[1].includes('Untrusted result text'), 'the page snapshot returns to the model');
    assert.equal(replies.at(-1).type, 'complete');
    assert.match(replies.map(message => message.text).join(''), /Found it\./);
  });
}

test('ordinary chat and page sharing do not authorize web search', async () => {
  assert.equal(browserTools.some(tool => /search/i.test(tool.name)), false);
  const declarations = browserTools.map(tool => ({ type: 'function', name: tool.name }));
  assert.throws(() => verifyCodexTools([...declarations, { type: 'web_search' }], browserTools), /outside/);
  for (const chat of [{}, { includeContext: true }]) {
    const messages = [];
    const host = new HostController([{ id: 'codex', discover: async () => ({}), chat: (_chat, api) => api.callTool('browser_navigate', { url }, browserTools) }],
      message => messages.push(message));
    await host.receive(validateChat({ type: 'chat', id: 'off', provider: 'codex', model: 'fixture', message: 'Search', ...chat }));
    assert.equal(messages.some(message => message.type === 'tool'), false);
    assert.match(messages.at(-1).error, /not permitted/);
  }
  for (const chat of [{ researchSources: [{}] }, { context: { kind: 'pdf-view' } }]) {
    assert.equal(allowedTools(chat).some(tool => tool.name === 'web_search'), false);
  }
});

test('each access mode says how a requested search can run', () => {
  assert.match(browserAccess({ control: true }), /You can search the web with browser_navigate/);
  for (const chat of [{}, { includeContext: true }, { researchSources: [{}] }, { context: { kind: 'pdf-view' } }]) {
    assert.match(browserAccess(chat), /search block/);
    assert.match(browserAccess(chat), /Never claim that you searched/);
    assert.doesNotMatch(browserAccess(chat), /browser_navigate/);
  }
  const prompt = promptText({ message: 'Show me a picture of the tower' });
  assert.match(prompt, /image that already exists/);
  assert.match(prompt, /cannot generate images in this reply/);
});

test('Web search goes through the worker and returns citation IDs and previews without sharing browser data', async t => {
  const fake = fakeChrome();
  const port = panel();
  installBackground(fake.api);
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const request = { type: 'chat', id: 'public', provider: 'codex', model: 'fixture', browserTask: 'search', message: 'Find tower opening hours' };
  const apiKey = 'FixtureSearchKey0123456';
  await fake.api.storage.local.set({ [SEARCH_KEY]: apiKey });
  const queries = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    if (typeof endpoint === 'string') return Response.json({});
    queries.push(endpoint);
    assert.equal(endpoint.origin, 'https://api.search.brave.com');
    assert.equal(options.headers['X-Subscription-Token'], apiKey);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const results = [
      { url: 'https://public.test/tower', title: 'Tower', description: 'Opening hours are 9 to 5.' },
      { url: 'javascript:alert(1)', title: 'Invalid' },
    ];
    if (endpoint.pathname.includes('/news/')) {
      return Response.json({ results: [{ ...results[0], description: 'The tower reopens tomorrow.' }] });
    }
    return Response.json({ web: { results } });
  });
  port.onMessage.emit({ ...request, profile: { name: 'Private name' }, history: [{ role: 'user', content: 'Private history' }] });
  await tick();
  const native = fake.native.sent.findLast(message => message.type === 'chat');
  assert.deepEqual(allowedTools(validateChat(JSON.parse(JSON.stringify(native)))).map(tool => tool.name), ['web_search', 'news_search', 'image_search', 'preview_source']);
  assert.ok(!JSON.stringify(native).includes('Private'));
  assert.ok(!JSON.stringify(native).includes(apiKey));
  assert.equal(fake.calls.some(call => ['attach', 'capture', 'navigate'].includes(call[0])), false);
  let seq = 0;
  const call = async (name, args) => {
    const requestId = 'tool-' + ++seq;
    fake.native.onMessage.emit({ type: 'tool', id: request.id, requestId, name, args });
    await tick();
    const result = fake.native.sent.find(message => message.requestId === requestId);
    assert.ok(result);
    return result;
  };
  assert.match((await call('preview_source', { sourceId: 'W5' })).error, /available/);
  const results = (await call('web_search', { query: 'Lisbon tower hours' })).result.results;
  assert.deepEqual(results, [{ sourceId: 'W1', url: 'https://public.test/tower', title: 'Tower', text: 'Opening hours are 9 to 5.', kind: 'web' }]);
  const news = await call('news_search', { query: 'Lisbon tower', freshness: 'pw' });
  assert.equal(news.error, undefined);
  assert.deepEqual(news.result.results, [{ ...results[0], sourceId: 'W2', kind: 'news', text: 'The tower reopens tomorrow.' }]);
  assert.equal(queries[1].pathname, '/res/v1/news/search');
  assert.equal(queries[1].searchParams.get('freshness'), 'pw');
  assert.equal((await call('web_search', { query: 'Last lookup' })).result.results[0].sourceId, 'W1');
  assert.match((await call('web_search', { query: 'Over limit' })).error, /three-search limit/);
  assert.deepEqual((await call('preview_source', { sourceId: 'W2' })).result, { staged: 'W2' });
  fake.native.onMessage.emit({ type: 'complete', id: request.id });
  assert.deepEqual(port.sent.at(-1).citations.map(source => source.sourceId), ['W1', 'W2']);
  assert.deepEqual(port.sent.at(-1).previews, [{ title: 'Tower', url: 'https://public.test/tower', kind: 'news', text: 'The tower reopens tomorrow.' }]);
});

test('keyless web and image search run through the worker without cookies, a key or tab access', async t => {
  const fake = fakeChrome();
  const port = panel();
  installBackground(fake.api);
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const endpoints = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    if (typeof endpoint === 'string') return Response.json({});
    endpoints.push(endpoint);
    assert.equal(options.headers['X-Subscription-Token'], undefined);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    if (endpoint.origin !== 'https://commons.wikimedia.org') return new Response(publicResults);
    const subject = endpoint.searchParams.get('gsrsearch').split(' ')[0];
    const pages = Array.from({ length: 6 }, (_, index) => {
      const name = `${subject}_view${index || ''}`;
      const entry = photo.imageinfo[0];
      return { index, title: `File:${name}.jpg`, imageinfo: [{
        ...entry, descriptionurl: entry.descriptionurl.replace('Tower_view', name), thumburl: entry.thumburl.replaceAll('Tower_view', name),
      }] };
    });
    return Response.json({ query: { pages } });
  });
  const id = 'keyless';
  port.onMessage.emit({ type: 'chat', id, provider: 'claude', model: 'fixture', browserTask: 'search', message: 'Find hours and photos of the tower' });
  await tick();
  assert.equal(fake.native.sent.findLast(message => message.type === 'chat').id, id);
  const call = async (name, args) => {
    const requestId = name;
    fake.native.onMessage.emit({ type: 'tool', id, requestId, name, args });
    await tick();
    return fake.native.sent.findLast(message => message.requestId === requestId);
  };
  const web = await call('web_search', { query: 'Tower & garden', freshness: 'pw' });
  assert.deepEqual(web.result.results, [{
    sourceId: 'W1', url: 'https://search.brave.com/go/v1/tower123', title: 'Tower & garden',
    text: 'Open 9 to 5. © Public test', kind: 'web', site: 'public.test',
  }]);
  const image = await call('image_search', { query: 'Tower' });
  assert.equal(image.result.results.length, 6);
  assert.deepEqual(image.result.results[0], {
    sourceId: 'W2', url: photo.imageinfo[0].descriptionurl, title: 'Tower view', text: '', kind: 'image',
  });
  assert.equal((await call('image_search', { query: 'Garden' })).result.results.length, 6);
  assert.equal(endpoints[0].origin + endpoints[0].pathname, 'https://search.brave.com/search');
  assert.equal(endpoints[0].searchParams.get('tf'), 'pw');
  assert.equal(endpoints[0].searchParams.get('q'), 'Tower & garden');
  assert.equal(endpoints[1].origin + endpoints[1].pathname, 'https://commons.wikimedia.org/w/api.php');
  assert.equal(fake.calls.some(call => ['attach', 'capture', 'navigate'].includes(call[0])), false);
  fake.native.onMessage.emit({ type: 'complete', id });
  assert.deepEqual(port.sent.at(-1).previews.map(result => result.title),
    ['Tower view', 'Garden view', 'Tower view1', 'Garden view1', 'Tower view2', 'Garden view2']);
  assert.equal(port.sent.at(-1).previews[0].image, photo.imageinfo[0].thumburl.split('?')[0]);
  assert.equal(port.sent.at(-1).citations[0].site, 'public.test');
});

test('search returns clear errors for a challenge, private query, and oversized body', async () => {
  const args = { query: 'Tower', kind: 'web' };
  await assert.rejects(searchPublicWeb({ ...args, fetcher: async () => new Response('<form id="challenge">Verify</form>') }), /readable results/);
  await assert.rejects(searchPublicWeb({ ...args, query: 'token: abc123', fetcher: assert.fail }), /private information/);
  await assert.rejects(searchPublicWeb({ ...args, fetcher: async () => new Response('x'.repeat(513 * 1024)) }), /read the Brave Search/);
  assert.deepEqual(await searchPublicWeb({ ...args, fetcher: async () => new Response('<h1>No results found</h1>') }), []);
});

test('when Brave limits requests, Wikipedia can supply labeled background and Breezer offers the original query', async t => {
  const fake = fakeChrome();
  const port = panel();
  installBackground(fake.api);
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const endpoints = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    if (typeof endpoint === 'string') return Response.json({});
    endpoints.push(endpoint);
    assert.equal(options.credentials, 'omit');
    if (endpoint.searchParams.get('q') === 'Tower garden') return new Response(publicResults);
    if (endpoint.origin === 'https://search.brave.com') return new Response('Rate limit', { status: 429 });
    if (endpoint.origin === 'https://www.bing.com') return new Response('Unavailable', { status: 503 });
    assert.equal(endpoint.origin, 'https://en.wikipedia.org');
    assert.equal(endpoint.searchParams.get('srsearch'), 'Belém Tower');
    return Response.json({ query: { search: [{ title: 'Belém Tower', pageid: 1608923, snippet: '<span class="searchmatch">Belém Tower</span> is in Lisbon.' }] } });
  });
  const id = 'limited';
  port.onMessage.emit({ type: 'chat', id, provider: 'codex', model: 'fixture', browserTask: 'search', message: 'Look up Belém Tower' });
  await tick();
  const call = async (name, args) => {
    fake.native.onMessage.emit({ type: 'tool', id, requestId: name, name, args });
    await tick();
    return fake.native.sent.findLast(message => message.requestId === name);
  };
  const web = await call('web_search', { query: 'Belém Tower' });
  assert.deepEqual(web.result.results, [{
    sourceId: 'W1', url: 'https://en.wikipedia.org/?curid=1608923', title: 'Belém Tower',
    text: 'Belém Tower is in Lisbon.', kind: 'web', site: 'Wikipedia', scope: 'encyclopedia',
  }]);
  const news = await call('news_search', { query: 'Belém Tower reopening', freshness: 'pw' });
  assert.match(news.error, /request limit/);
  assert.equal((await call('web_search', { query: 'Tower garden' })).result.results.length, 1);
  assert.deepEqual(endpoints.map(url => url.hostname), ['search.brave.com', 'www.bing.com', 'en.wikipedia.org', 'search.brave.com', 'search.brave.com']);
  fake.native.onMessage.emit({ type: 'complete', id });
  assert.deepEqual(port.sent.at(-1).previews, [
    { kind: 'search-fallback', searchKind: 'web', query: 'Belém Tower' },
    { kind: 'search-fallback', searchKind: 'news', query: 'Belém Tower reopening' },
  ]);
});

test('only explicit public lookup requests switch from chat to search', () => {
  const detect = input => detectBrowserTask(input, { allowSearch: true, allowImage: true });
  for (const input of ['Search the web for ferry times', 'Search news about the Olympics', 'Look up the tower opening hours online',
    'Show me an image of Belém Tower', 'Find pictures of the tower', 'Find a photo of the site of the original Olympics']) {
    assert.equal(detect(input), 'search', input);
  }
  for (const input of ['Find pictures on this page', 'Look up that value in this article', 'Look up the invoice total in this PDF',
    'Show me an image of the chart in the PDF', 'Find a picture of the figure in my PDF',
    'Show me an image of the first page of my PDF', 'Find a picture of page two of our document',
    'Find a picture of the chart in this web document',
    'Make an image of page two of my PDF',
    'Look up my invoice total', 'Show me an image of https://example.org/pic.png',
    'How does web search work?']) assert.equal(detect(input), '', input);
  assert.equal(detect('Create an image of a blue pear'), 'image');
});

test('citation and preview links accept long selected-tab URLs', () => {
  const url = 'https://public.test/' + 'a'.repeat(3000);
  assert.equal(readableSourceURL(url)?.href, url);
});

test('existing images stay in chat while new artwork uses image generation', () => {
  const task = text => detectBrowserTask(text, { allowImage: true });
  for (const text of ['Create an image of a blue pear', 'Draw a picture of a spider hanging from the web', 'Generate an image of a page turning in a storybook',
    'Make a poster showing the history of websites']) assert.equal(task(text), 'image', text);
  for (const text of ['Show me an image of the Eiffel Tower', 'Find a picture of a fox', 'Link to a photo of the tower', 'What is the source of this image?',
    'Make an image of the chart on this page', 'Create an image of the photo at https://images.example/a.png', 'Make a picture of the tower from Wikipedia']) {
    assert.equal(task(text), '', text);
  }
});

test('automatic lookup answers the CLI question with citations and keeps earlier context out of the query', async t => {
  const fake = fakeChrome();
  const port = panel();
  installBackground(fake.api);
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  const queries = [];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    if (typeof endpoint === 'string') return Response.json({});
    assert.equal(options.credentials, 'omit');
    queries.push(endpoint.searchParams.get('q'));
    return new Response(publicResults);
  });
  const id = 'automatic';
  const message = 'what is the antigravity cli login command';
  port.onMessage.emit({ type: 'chat', id, message, provider: 'codex', model: 'fixture', autoSearch: true,
    profile: { name: 'Private name' }, history: [{ role: 'user', content: 'Private history' }] });
  await tick();
  const request = fake.native.sent.findLast(item => item.type === 'chat');
  assert.match(browserAccess(request), /Use web_search proactively/);
  assert.ok(allowedTools(request).some(tool => tool.name === 'web_search'));
  for (const extra of [{ autoSearch: false }, { attachments: [{}] }, { includeContext: true }, { control: true },
    { context: {} }, { researchSources: [{}] }, { recallOS: {} }, { summaryOnly: true }]) {
    assert.ok(!allowedTools({ ...request, ...extra }).some(tool => tool.name === 'web_search'));
  }
  const lookup = async query => {
    fake.native.onMessage.emit({ type: 'tool', id, name: 'web_search', requestId: query, args: { query } });
    await tick();
    return fake.native.sent.at(-1);
  };
  assert.match((await lookup('private history')).error, /public keywords/);
  const query = 'Antigravity CLI login command';
  assert.equal((await lookup(query)).result.results[0].sourceId, 'W1');
  assert.deepEqual(queries, [query]);
  assert.equal(port.sent.filter(item => item.type === 'search-progress').at(-1).sites[0].site, 'public.test');
  fake.native.onMessage.emit({ type: 'complete', id });
  assert.equal(port.sent.at(-1).citations[0].sourceId, 'W1');
});

test('automatic search and account tools cannot chain in either order', async () => {
  for (const order of [['web_search', 'organato_list_items'], ['organato_list_items', 'web_search']]) {
    const seen = [];
    const host = new HostController([{ id: 'codex', discover: async () => ({}), chat: async (_chat, api) => {
      for (const name of order) await api.callTool(name, name === 'web_search' ? { query: 'news' } : {});
    } }], message => {
      if (message.type === 'tool') {
        seen.push(message.name);
        void host.receive({ type: 'toolResult', id: message.id, requestId: message.requestId, result: {} });
      } else if (message.type === 'error') seen.push(message.error);
    }, { prepareChat: async () => true, integrationTool: async name => { seen.push(name); return {}; } });
    await host.receive({ type: 'chat', id: 'scope', provider: 'codex', model: 'fixture', autoSearch: true, message: 'news' });
    assert.equal(seen[0], order[0]);
    assert.match(seen[1], /separate messages/);
  }
});

test('a keyless web lookup falls back to public RSS with no cookies or referrer', async () => {
  const providers = [];
  const results = await searchPublicWeb({ kind: 'web', query: 'CLI documentation', onFallback: name => providers.push(name),
    fetcher: async (url, options) => {
      if (url.hostname === 'search.brave.com') return new Response('', { status: 429 });
      assert.equal(url.origin + url.pathname, 'https://www.bing.com/search');
      assert.equal(url.searchParams.get('q'), 'CLI documentation');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.referrerPolicy, 'no-referrer');
      return new Response('<rss><channel><item><link>https://docs.test/</link><title>CLI &amp; tools</title><description>Use the help command.</description></item>' +
        '<item><link>file:///invalid</link></item></channel></rss>');
    } });
  assert.deepEqual(providers, ['Bing']);
  assert.deepEqual(results, [{ url: 'https://docs.test/', title: 'CLI & tools', text: 'Use the help command.', kind: 'web' }]);
});
