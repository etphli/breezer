import { ASSISTANT_BUILD } from './assistant-build.js';
import { HAS_NATIVE_HELPER, NATIVE_HOST } from './platform.js';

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
