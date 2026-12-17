import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { localOrigin } from '../../features/ai/extension/tab-indicators.js';

const api = new URL('../../features/workspace/native/chrome/browser/extensions/api/breezer_private/', import.meta.url);
const read = name => readFileSync(new URL(name, api), 'utf8');
const native = read('network_panel_api.cc');
const [guards, opening] = native.split('DevToolsWindow::OpenDevToolsWindow(');

test('Network requires a sidebar gesture and revalidates the active local tab in its own window', () => {
  const base = read('breezer_private_api.cc');
  const helper = base.slice(base.indexOf('BreezerPrivateFunction::GetCommandBrowser()')).split('\n}')[0];
  for (const check of ['!user_gesture()', 'GetCallerBrowser()', 'TYPE_NORMAL', 'IsInPrimaryMainFrame()', '/sidebar?w=']) {
    assert.ok(helper.includes(check), check);
  }
  for (const check of [
    'GetCommandBrowser()', '!browser->IsActive()', '!profile->IsRegularProfile()',
    'contents->GetController().GetPendingEntry()',
    'source_url().GetPath() != "/workspace.html"', 'browser->GetTabStripModel()->GetActiveWebContents()',
    'contents->GetBrowserContext() != profile', 'GetTabId(contents) != args()[0].GetInt()',
    'GetLastCommittedURL().spec() != args()[1].GetString()', 'GetVisibleURL() != contents->GetLastCommittedURL()',
    '!IsLocalDevelopmentPage(contents->GetLastCommittedURL())', 'SchemeIsHTTPOrHTTPS()', 'DomainIs("localhost")',
    'HostIsIPAddress() && url.host().starts_with("127.")', 'url.host() == "[::1]"', 'url.host() == "0.0.0.0"',
  ]) assert.ok(guards.includes(check), check);
  assert.doesNotMatch(native, /GetTabById|GetLastActive/);
});

test('Network honors Chromium policy and preserves existing DevTools sessions', () => {
  assert.match(guards, /!chrome::IsCommandEnabled\(browser, IDC_DEV_TOOLS\)\s*\|\|\s*!DevToolsWindow::AllowDevToolsFor\(profile, contents\)\)\s*\{\s*return RespondNow\(Error/);
  assert.match(guards, /already_open =\s*DevToolsWindow::GetInstanceForInspectedWebContents\(contents\) != nullptr/);
  assert.match(opening, /contents, profile, DevToolsOpenedByAction::kUnknown,\s*content::DevToolsManagerDelegate::DevToolsOptions\("network"\)/);
  assert.match(opening, /WithArguments\(!already_open\)/);
  assert.doesNotMatch(native, /DevToolsAgentHost|DispatchProtocolMessage|ExecuteJavaScript|ToggleDevToolsWindow|->Close\(/);
});

test('sidebar invokes the native shortcut immediately and reports existing sessions and policy failures', async () => {
  const source = readFileSync(new URL('../../features/ai/extension/workspace.js', import.meta.url), 'utf8');
  const bridge = source.match(/export (function callBridge\([\s\S]*?\n})/)[1];
  const actions = source.match(/function canInspectNetwork\([\s\S]*?async function inspectNetwork\([\s\S]*?\n}/)[0];
  const api = { runtime: {}, breezerPrivate: {} };
  const messages = [];
  const { canInspectNetwork, inspectNetwork } = runInNewContext(
    `${bridge}\n${actions}\n({canInspectNetwork, inspectNetwork})`,
    { api, localOrigin, showToast: message => messages.push(message), errorText: error => error.message },
  );
  const tab = { active: true, id: 42, url: 'http://localhost:8000/app' };
  assert.ok(!canInspectNetwork(tab));
  const calls = [];
  api.breezerPrivate.openNetworkPanel = (id, url, callback) => {
    calls.push([id, url]);
    callback(calls.length === 1);
  };
  assert.ok(canInspectNetwork(tab));
  for (const change of [{ active: false }, { incognito: true }, { pendingUrl: 'https://example.org' },
    { url: 'https://localhost.example.org' }]) assert.ok(!canInspectNetwork({ ...tab, ...change }));
  assert.deepEqual(calls, []);
  const opening = inspectNetwork(tab.id, tab.url);
  assert.deepEqual(calls, [[tab.id, tab.url]]);
  await opening;
  assert.deepEqual(messages, []);
  await inspectNetwork(tab.id, tab.url);
  assert.match(messages.shift(), /Select Network/);
  api.runtime.lastError = { message: 'Developer Tools are unavailable for this page.' };
  await inspectNetwork(tab.id, tab.url);
  assert.deepEqual(messages, [api.runtime.lastError.message]);
});
