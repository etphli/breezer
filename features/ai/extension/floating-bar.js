import { fitsAddressText, installAddressSuggestions } from './address-suggestions.js';
import { readExperiments } from './experiment-preferences.js';
import { installCommandBar } from './command-bar.js';
import { readAppearance, resolveTheme } from './panel-theme.js';

const input = document.getElementById('address');
const guide = document.getElementById('guide');
const status = document.getElementById('status');
const settings = document.getElementById('command-settings');
const say = (text, state = '') => {
  status.textContent = text;
  status.dataset.state = state;
};
let submitting = false;
const active = () => !settings.open && !submitting;
const windowId = Number(new URLSearchParams(location.search).get('w'));
// Ask the owning sidebar for its normal insertion point. Top layouts have
// no sidebar listener and use Chromium's default placement.
const placement = windowId > 0 ? chrome.runtime.sendMessage({
  type: 'breezer.workspace.new-tab-placement', windowId,
}).catch(() => undefined) : undefined;
const commands = installCommandBar({
  api: chrome, root: document, input, active, say,
  popup: {
    async createTab(tab) {
      const plan = await placement;
      return chrome.tabs.create({ ...tab, windowId, index: plan?.tabIndex, openerTabId: plan?.tabId });
    },
  },
  listen: (target, name, handler) => target.addEventListener(name, handler),
  subscribe: (event, handler) => event?.addListener(handler),
  refresh(restore = true) {
    suggestions.close({ restore });
    guide.hidden = !commands.enabled;
    input.placeholder = commands.enabled ? 'Search, find tabs or run a command' : 'Search or type an address';
    guide.textContent = commands.folder ? commands.folder + ' · Backspace to go back' : '@ Find a tab　 > Actions and folders';
    if (active()) suggestions.update();
  },
});
const suggestions = installAddressSuggestions({
  api: chrome, root: document, input, list: document.getElementById('results'), commands,
  isActive: active, onOpen: submit,
  onCount: count => input.setAttribute('aria-expanded', String(Boolean(count))),
});

async function submit() {
  if (!active()) return;
  const text = input.value.trim();
  if (!text && (!suggestions.explicitlySelected() || !suggestions.selected()?.run)) return;
  const selected = suggestions.selected();
  say('');
  if (commands?.enabled && selected?.run) {
    suggestions.close({ restore: true });
    try {
      const result = selected.run();
      // Folders and keyword hints redraw synchronously inside run().
      submitting = true;
      await result;
      if (!settings.open && !commands.folder && !selected.id?.startsWith('keyword-') && !status.textContent) window.close();
    } catch (error) {
      say(error.message || 'Couldn’t run that command.', 'error');
    } finally {
      submitting = false;
    }
    return;
  }
  if (commands?.enabled && (commands.folder || /^[>@]/.test(text) || input.dataset.keyword)) {
    say('No matching result. Edit your search or press Esc.');
    return;
  }
  if (!text || !fitsAddressText(text)) {
    say('Enter a shorter search or address.', 'error');
    return;
  }
  submitting = true;
  try {
    await suggestions.open((await placement) ?? {});
    window.close();
  } catch {
    submitting = false;
    say('Couldn’t open that address. Edit it or try again.', 'error');
    input.focus();
  }
}

function cancel() {
  suggestions.close();
  window.close();
}

document.getElementById('cancel').addEventListener('click', cancel);
input.addEventListener('input', () => say(''));
document.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented || settings.open) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    cancel();
    return;
  }
  if (event.target !== input || !active()) return;
  if (commands?.key(event, suggestions.selected())) { event.preventDefault(); return; }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    if (!event.repeat) void submit();
  } else if (suggestions.key(event.key)) event.preventDefault();
});
window.addEventListener('pagehide', () => commands?.dispose(), { once: true });
input.focus();
void readAppearance(chrome).then(appearance => {
  const { scheme } = resolveTheme(appearance, matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.scheme = scheme;
});
void readExperiments(chrome).then(({ glass, glassOpacity }) => {
  // Let more of the page show through than the surrounding chrome. CSS
  // provides a contrast floor for each scheme, even over solid black or white.
  const opacity = glass ? Math.max(0, 100 - Math.round((100 - glassOpacity) * 1.15)) : 100;
  document.documentElement.style.setProperty('--opacity', opacity + '%');
});
