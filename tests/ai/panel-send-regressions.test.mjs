import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as experiments from '../../features/ai/extension/experiments.js';
import { detectBrowserTask } from '../../features/ai/extension/browser-task-intent.js';
import { themeReferenceImages } from '../../features/ai/extension/theme-references.js';
import { MODEL_KEY, preferredModel } from '../../features/ai/extension/model-catalog.js';

const source = fs.readFileSync(new URL('../../features/ai/extension/panel.js', import.meta.url), 'utf8');
const keydownStart = "document.addEventListener('keydown', (event) => {";

// The same isolated panel harness as replace-stream-regressions, plus the
// document-level Escape listener.
function panelHarness() {
  const posts = [], elements = new Map(), listeners = {};
  let openDialog = null;
  const node = () => ({ children: [], style: {}, value: '', hidden: false, scrollTop: 0, scrollHeight: 300, clientHeight: 100,
    classList: { add() {}, toggle() {} }, setAttribute() {}, focus() {}, setSelectionRange() {}, scrollIntoView() {},
    append(...children) { for (const child of children) { this.children.push(child); child.parentElement = this; } },
    replaceChildren(...children) { this.children = []; this.append(...children); }, querySelector(selector) { return this.children.find(child => '.' + child.className === selector); },
    addEventListener(type, fn) { this[type] = fn; },
  });
  const get = id => { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); };
  const document = { getElementById: get, createElement: node, createElementNS: node, body: node(), activeElement: null,
    addEventListener(type, fn) { listeners[type] = fn; },
    querySelector: selector => (selector === 'dialog[open]' ? openDialog : null),
  };
  const chrome = { storage: { session: { async set() {}, async get(key) { return { [key]: [] }; } }, local: { async get() { return {}; } } },
    windows: { async getCurrent() { return { id: 7 }; } },
    runtime: { connect() { return { postMessage(value) { posts.push(JSON.parse(JSON.stringify(value))); }, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }; } },
    breezerPrivate: { async authorizeCurrentPage() { return true; } },
  };
  const context = vm.createContext({ document, chrome, crypto: { randomUUID: () => 'turn' }, ...experiments, detectBrowserTask, themeReferenceImages,
    MODEL_KEY, preferredModel, listenForNewTabAsk() {}, ResearchSources: class { size = 0; selected = new Map(); clear() {} },
    requestAnimationFrame() {}, renderMessage(body, text) { body.textContent = text; },
    createMessageStream() { return { append() {}, dispose() {} }; }, renderReplyWidget: () => null,
  });
  const prefix = source.replace(/^import .*;\n/gm, '').split("$('composer').addEventListener")[0];
  const initialize = source.slice(source.indexOf('function restoreNewTabDraft('), source.indexOf('void startPanelTheme();'));
  const keydown = source.slice(source.indexOf(keydownStart), source.indexOf('\n});\n', source.indexOf(keydownStart)) + 4);
  assert.ok(keydown.startsWith(keydownStart));
  vm.runInContext(prefix + '\n' + initialize + `
    selectedModel = () => ({provider: {id: 'fixture'}, model: {id: 'fixture'}});
    selectedSettings = () => ({reasoning: '', speed: 'standard'});
    updateControls = () => {}; setModelMenu = () => {}; applyProfile = () => {}; revealPanel = () => {};
    ${keydown}
    globalThis.api = {state, send, setPage};
  `, context);
  const api = context.api;
  api.state.includeContext = false;
  api.state.messages = [];
  api.state.port = chrome.runtime.connect();
  get('model-menu').hidden = true;
  return { ...api, posts, get, chrome,
    setDialog(value) { openDialog = value; },
    escape(extra = {}) { listeners.keydown({ key: 'Escape', defaultPrevented: false, ...extra }); },
    async start(text = 'question') { get('prompt').value = text; await api.send(); return api.state.running; },
  };
}

test('O1: Escape inside an open native dialog closes only the dialog, not the running reply', async () => {
  const h = panelHarness();
  await h.start();
  assert.ok(h.state.running);
  h.setDialog({ id: 'profile-dialog' });
  h.escape();
  assert.ok(h.state.running, 'the reply keeps running');
  assert.equal(h.posts.some(message => message.type === 'cancel'), false);
  h.setDialog(null);
  h.escape({ defaultPrevented: true });
  assert.ok(h.state.running, 'a handled Escape is ignored');
  h.escape();
  assert.equal(h.state.running, null, 'Escape in the panel still stops a reply');
  assert.ok(h.posts.some(message => message.type === 'cancel'));
});

test('A web document image request keeps the shared URL and tab ID in chat', async () => {
  const h = panelHarness();
  h.state.page = { tabId: 7, url: 'https://example.test/page', title: 'Example' };
  h.state.includeContext = true;
  await h.start('Find a picture of the chart in this web document');
  const chat = h.posts.find(message => message.type === 'chat');
  assert.equal(chat.tabId, 7);
  assert.equal(chat.pageUrl, 'https://example.test/page');
  assert.equal(chat.includeContext, true);
  assert.equal(chat.browserTask, undefined);
});

test('A PDF that replaced the web page the chip showed is not sent under the old chip', async () => {
  const h = panelHarness();
  h.chrome.breezerPrivate.captureCurrentPdfContext = async () => ({ isPdf: true, imageDataUrl: 'data:image/jpeg;base64,AA==' });
  h.state.page = { tabId: 7, url: 'https://example.test/page', title: 'Example', pdf: false };
  h.state.includeContext = true;
  await h.start('Read this page');
  assert.equal(h.posts.some(message => message.type === 'chat'), false);
});

test('An image request about a shared PDF still sends its viewport and URL in chat', async () => {
  const h = panelHarness();
  h.chrome.breezerPrivate.isCurrentPdf = async () => true;
  h.chrome.breezerPrivate.captureCurrentPdfContext = async () => ({ isPdf: true, imageDataUrl: 'data:image/jpeg;base64,AA==' });
  h.setPage({ tabId: 7, url: 'file:///Users/me/report.pdf', title: 'report.pdf' });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(h.state.page?.pdf, true);
  h.state.includeContext = true;
  await h.start('Show me an image of the first page of my PDF');
  const chat = h.posts.find(message => message.type === 'chat');
  assert.ok(chat?.pdfView);
  assert.equal(chat.pageUrl, 'file:///Users/me/report.pdf');
  assert.equal(chat.browserTask, undefined);
});
