import { ASSISTANT_BUILD } from './assistant-build.js';
import { HAS_NATIVE_HELPER, NATIVE_HOST, PLATFORM } from './platform.js';

export const COMPONENT_KEY = 'breezer.assistant.component.v1';
const legacyKeys = ['breezerModel', 'breezerModelPreferences', 'breezerProfile', 'breezerChats',
  'breezer.ai.context.v1', 'breezer.assistant.braveSearchKey', 'breezerAgentControlEnabled'];
const supported = api => HAS_NATIVE_HELPER && !api.extension?.inIncognitoContext;
const invalid = 'Couldn’t verify Breezer AI. Repair or update Breezer and try again.';

async function verified(payload) {
  if (typeof payload !== 'string' || payload.length > ASSISTANT_BUILD.bytes) return false;
  const bytes = new TextEncoder().encode(payload);
  if (bytes.length !== ASSISTANT_BUILD.bytes) return false;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') === ASSISTANT_BUILD.sha256;
}

// A single local write commits the entire verified install. A failed upgrade
// leaves the last working payload in place for a rolled-back browser.
export async function installAssistant(api, signal, committing = () => {}) {
  if (!supported(api) || !ASSISTANT_BUILD) throw new Error('Open Assistant settings in a regular Breezer window.');
  const timeout = AbortSignal.timeout(15000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  stop.throwIfAborted();
  const reply = await Promise.race([
    api.runtime.sendNativeMessage(NATIVE_HOST, { type: 'assistant-package' }),
    new Promise((_, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true })),
  ]);
  if (reply?.type !== 'assistant-package' || !await verified(reply.payload)) throw new Error(invalid);
  stop.throwIfAborted();
  committing();
  const record = { sha256: ASSISTANT_BUILD.sha256, payload: reply.payload };
  await api.storage.local.set({ [COMPONENT_KEY]: record });
  return record;
}

export async function assistantState(api, { migrate = false } = {}) {
  if (!supported(api)) return null;
  if (!ASSISTANT_BUILD) return { source: true };
  try {
    const saved = await api.storage.local.get(migrate ? [COMPONENT_KEY, ...legacyKeys] : COMPONENT_KEY);
    const record = saved[COMPONENT_KEY];
    if (record?.sha256 === ASSISTANT_BUILD.sha256) return await verified(record.payload) ? record : null;
    if (!migrate) return null;
    // Release notes and completed setup are also written after a skip.
    // Only carry over an assistant preference or saved conversation.
    const legacy = record === undefined && legacyKeys.some(key => Boolean(saved[key]));
    if (legacy || record?.sha256) return await installAssistant(api);
    if (record === undefined) await api.storage.local.set({ [COMPONENT_KEY]: null });
  } catch { /* Keep browsing available. Settings offers a manual retry. */ }
  return null;
}

export async function readyAssistant(api) {
  if (!supported(api)) return null;
  if (ASSISTANT_BUILD) {
    try {
      if (!await api.runtime.sendMessage({ type: 'assistant-ready' })) return null;
    } catch { return null; }
  }
  return assistantState(api);
}

export function connectAssistant(api, state) {
  const port = api.runtime.connectNative(NATIVE_HOST);
  if (state.payload) port.postMessage({ type: 'assistant-activate', assistant: state.payload });
  return port;
}

export function mountInstaller(api, container, installed, busy = () => {}) {
  container.querySelector('[data-package-size]').textContent =
    `About ${Math.round(ASSISTANT_BUILD.bytes / 1000)} KB. Installs offline without downloading models.`;
  const button = container.querySelector('button');
  const status = container.querySelector('[role=status]');
  const label = 'Install Breezer AI';
  let pending;
  const cancel = () => {
    pending?.abort();
    pending = null;
    busy(false);
    button.textContent = label;
    status.textContent = 'Installation cancelled.';
  };
  button.addEventListener('click', async () => {
    if (pending) return cancel();
    const operation = pending = new AbortController();
    button.textContent = 'Cancel installation';
    busy(true);
    status.textContent = 'Verifying the package…';
    try {
      await installAssistant(api, operation.signal, () => { button.disabled = true; });
    } catch (error) {
      if (operation.signal.aborted) return;
      pending = null;
      busy(false);
      button.disabled = false;
      button.textContent = 'Try again';
      status.textContent = error.name === 'TimeoutError' ? 'The local helper didn’t respond. Try again.'
        : error.message === invalid ? invalid : 'Couldn’t install Breezer AI. Check free space and try again.';
      return;
    }
    pending = null;
    busy(false);
    button.hidden = true;
    status.textContent = 'Breezer AI is installed.';
    installed();
  });
  addEventListener('pagehide', () => { if (pending && !button.disabled) cancel(); }, { once: true });
}

// Looks for the Codex and Claude Code command line tools and whether each is
// signed in. It asks the tools about themselves, so it uses none of the plan.
export async function findAccounts(api, assistant) {
  let timer;
  try {
    const reply = await Promise.race([
      api.runtime.sendNativeMessage(NATIVE_HOST, { type: 'init', assistant: assistant.payload }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), 90_000); }),
    ]);
    if (reply?.type !== 'status' || !Array.isArray(reply.providers)) throw new Error('No provider status');
    return reply.providers;
  } finally { clearTimeout(timer); }
}

const WINDOWS = PLATFORM === 'windows';
const TERMINAL = WINDOWS ? 'PowerShell' : 'Terminal';
// Both installers put the tool in ~/.local/bin, which a new Terminal may not search.
const TOOLS = [
  { id: 'codex', name: 'Codex', plan: 'Included with ChatGPT Plus, Pro, Business, Edu and Enterprise.',
    install: WINDOWS ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    login: 'codex login', firstLogin: WINDOWS ? null : '~/.local/bin/codex login', guide: 'https://developers.openai.com/codex/cli' },
  { id: 'claude', name: 'Claude Code', plan: 'Needs Claude Pro, Max, Team or Enterprise, or a Console account. The free plan doesn’t include it.',
    install: WINDOWS ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude auth login', firstLogin: WINDOWS ? '& "$HOME\\.local\\bin\\claude.exe" auth login' : '~/.local/bin/claude auth login', guide: 'https://code.claude.com/docs/en/setup' },
];
export const USAGE_NOTICE = 'Breezer AI works through Codex or Claude Code on your own account. Everything you ask it counts towards that plan’s usage limits.';

const accountState = provider => provider?.available ? provider.authenticated ? 'ready' : 'signed-out'
  : !provider || /not found/i.test(provider.error ?? '') ? 'missing' : 'problem';

// The account list in setup and Assistant settings. `check` runs findAccounts;
// `changed` hears the names of the tools that are ready, or null while unknown.
export function mountAccounts(container, { check, changed = () => {} }) {
  const node = (tag, className = '', text = '') => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    return element;
  };
  const status = node('p', 'accounts-status');
  status.setAttribute('role', 'status');
  const head = node('div', 'accounts-head'), list = node('div', 'accounts-list');
  const again = node('button', 'btn button accounts-check', 'Check again');
  again.type = 'button';
  container.classList.add('accounts');
  head.append(status, again);
  container.replaceChildren(head, list);

  const step = (text, command) => {
    const item = node('li', '', text);
    if (command) {
      const row = node('div', 'account-command'), copy = node('button', 'btn button', 'Copy');
      copy.type = 'button';
      copy.setAttribute('aria-label', `Copy ${command}`);
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(command); copy.textContent = 'Copied'; }
        catch { copy.textContent = 'Couldn’t copy'; }
        setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
      });
      row.append(node('code', '', command), copy);
      item.append(row);
    }
    return item;
  };
  const openTerminal = WINDOWS ? 'Open PowerShell from the Start menu.' : 'Open Terminal: press Command-Space, type Terminal, then press Return.';

  function account(tool, provider) {
    const state = accountState(provider);
    const label = { ready: 'Installed and signed in', 'signed-out': 'Installed, not signed in', missing: `Not found on this ${WINDOWS ? 'PC' : 'Mac'}`, problem: 'Needs attention' }[state];
    const heading = [node('strong', '', tool.name), node('span', 'account-state', label)];
    if (state === 'ready') {
      const row = node('div', 'account');
      row.dataset.state = state;
      row.append(...heading);
      return row;
    }
    const details = node('details', 'account'), summary = node('summary'), steps = node('ol');
    details.dataset.state = state;
    details.name = 'breezer-account';
    summary.append(...heading, node('span', 'account-action', state === 'missing' ? 'Install' : state === 'signed-out' ? 'Sign in' : 'Fix'));
    if (state === 'problem') details.append(summary, node('p', 'account-error', provider.error || `${tool.name} didn’t respond.`));
    else details.append(summary, node('p', '', tool.plan));
    if (state !== 'signed-out') {
      steps.append(step(openTerminal), step(`Paste this to ${state === 'missing' ? 'install' : 'update'} ${tool.name}, then press Return.`, tool.install));
      if (state === 'missing' && tool.firstLogin) steps.append(step('When it finishes, paste this and sign in to your account in the browser.', tool.firstLogin));
    } else {
      // Windows keeps Breezer's Codex sign-in in its own folder, so the helper supplies the command.
      steps.append(step(openTerminal), step('Paste this, press Return and sign in to your account in the browser.', provider.setup || tool.login));
    }
    steps.append(step('Come back here and choose Check again.'));
    const guide = node('a', '', `${tool.name} setup guide`);
    guide.href = tool.guide; guide.target = '_blank'; guide.rel = 'noreferrer';
    details.append(steps, guide);
    return details;
  }
  const busy = () => {
    container.dataset.state = 'checking';
    status.textContent = `Looking for Codex and Claude Code on this ${WINDOWS ? 'PC' : 'Mac'}…`;
    again.disabled = true;
    changed(null);
  };
  // Null means the check itself failed.
  const show = providers => {
    again.disabled = false;
    if (!providers) {
      container.dataset.state = 'failed';
      status.textContent = 'Breezer couldn’t check for them. Try again.';
      return;
    }
    const open = [...list.querySelectorAll('details[open]')].map(item => item.dataset.tool);
    const found = TOOLS.map(tool => providers.find(provider => provider?.id === tool.id));
    list.replaceChildren(...TOOLS.map((tool, index) => {
      const item = account(tool, found[index]);
      item.dataset.tool = tool.id;
      if (item.tagName === 'DETAILS') item.open = open.includes(tool.id);
      return item;
    }));
    const ready = TOOLS.filter((_, index) => accountState(found[index]) === 'ready').map(tool => tool.name);
    container.dataset.state = ready.length ? 'ready' : 'needed';
    status.textContent = ready.length ? `Breezer AI is ready to use ${ready.join(' or ')}.`
      : `You need one of these. Pick the plan you already pay for and follow its steps in ${TERMINAL}.`;
    changed(ready);
  };
  again.addEventListener('click', () => void check());
  return { busy, show };
}
