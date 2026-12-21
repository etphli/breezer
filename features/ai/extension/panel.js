import { localStorageChanges } from './storage-events.js';
import { ResearchSources, maskSecrets } from './research-sources.js';
import { searchIcon, readableSourceURL, renderSearchSources, renderSourcePreviews } from './assistant-search.js';
import { renderMessage, createMessageStream } from './render-message.js';
import { appendGeneratedImage, appendImageGallery, appendSearchFallback, renderReplyWidget, validGeneratedImage } from './reply-widgets.js';
import { MODEL_CHOICE_KEY, MODEL_KEY, rememberModel, connectedModel, modelProviders, preferredModel, providerLabel, selectModel } from './model-catalog.js';
import { startPanelTheme } from './panel-theme.js';
import { normalizeThemeProposal, readThemeState, renderThemeProposal, restorePreviousLook } from './browser-theme.js';
import { detectBrowserTask } from './browser-task-intent.js';
import { preparePastedImage } from './clipboard-image.js';
import { themeReferenceImages } from './theme-references.js';
import { PLATFORM } from './platform.js';
import { CHAT_ID_PREFIX, CHAT_INDEX_KEY, EXPERIMENTS_KEY, FULL_CHAT_PATH, FULL_CHAT_PREFIX, HANDOFF_TTL_MS, handoffKey, loadChat, normalizeExperiments, openChatKey, readChatEpoch, readExperiments, saveChat, startPersonalityLook, validChatId } from './experiments.js';

const BROWSER_TASKS = {
  agent: { label: 'Use new tabs', placeholder: 'What should Breezer do in new tabs?', prompt: '', sharing: 'New tabs close after this reply' },
  search: { label: 'Web search', placeholder: 'What should Breezer look up?', prompt: '', sharing: 'Public queries go to Brave or Wikimedia' },
  stats: { label: 'Browser stats', placeholder: 'Ask about your tabs or memory…', prompt: 'How many tabs are open, and how much memory are they using?', sharing: 'Tab titles and memory figures' },
  theme: { label: 'Theme design', placeholder: 'Describe a theme, background, or animation…', prompt: '', sharing: 'Page sharing off' },
  image: { label: 'Image generation', placeholder: 'Describe the image you want…', prompt: '', sharing: 'Only the prompt is sent to OpenAI' },
  restore: { label: 'Restore previous look', sharing: 'Changes appearance on this device' },
};

const MAX_ATTACHMENT_TOTAL = 2 * 1024 * 1024;
const attachmentSize = file => (file.text || file.image || '').length;
const STORED_IMAGE_BUDGET = 2_500_000;
const SAVED_MESSAGE_BATCH = 12;
const textExtension = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|rs|go|java|kt|swift|c|h|cpp|hpp|cs|sh|bash|zsh|sql|ya?ml|toml|ini|cfg|log|svg)$/i;

async function readAttachment(file, { validatedImage = false } = {}) {
  if (!file.size) throw new Error('This file is empty.');
  if (file.name.length > 255) throw new Error('Use a filename shorter than 256 characters.');
  if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    if (file.size > 512 * 1024) throw new Error('Images must be 512 KB or smaller.');
    const image = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read this image.'));
      reader.readAsDataURL(file);
    });
    if (!validatedImage) {
      const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This image could not be decoded.'); });
      bitmap.close();
    }
    return { name: file.name, image };
  }
  if (!file.type.startsWith('text/') && !textExtension.test(file.name)) throw new Error('Use text, code, CSV, PNG, JPEG, or WebP. Export PDF and Word documents as text first.');
  if (file.size > 96 * 1024) throw new Error('Text files must be 96 KB or smaller.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
  catch { throw new Error('Save this file as UTF-8 text and try again.'); }
  if (!text.trim() || /[\u0000-\u0008\u000e-\u001f]/.test(text)) throw new Error('This file has no readable text or contains binary data.');
  if (text.length > 24000) throw new Error('Text files must contain at most 24,000 characters. Split this file into smaller files.');
  return { name: file.name, text };
}

const $ = (id) => document.getElementById(id);
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function buttonEl(className, text) {
  const button = el('button', className, text);
  button.type = 'button';
  return button;
}
const fullChat = globalThis.location?.search === '?view=chat';
if (fullChat) document.documentElement.dataset.view = 'chat';
const state = {
  profile: { name: '', context: '' },
  recallOS: null,
  recallOSPreview: null,
  recallOSRequest: null,
  providers: [],
  discoveryPending: true,
  previewLabels: [],
  cachedChoice: null,
  selection: null,
  preferredModel: null,
  modelRefreshQueued: false,
  preferences: {},
  modelQuery: '',
  modelProvider: '',
  messages: [],
  attachments: [],
  readingFiles: false,
  retryMessage: null,
  fileGeneration: 0,
  includeContext: !fullChat,
  control: false,
  controlTabId: null,
  browserTask: null,
  running: null,
  page: null,
  pageKnown: fullChat,
  pageRevision: 0,
  restoringLook: false,
  newTabDraft: null,
  port: null,
  sessionKey: 'breezer-conversation',
  windowId: null,
  chatId: null,
  chatIdKey: null,
  chatEpoch: null,
  openedChat: false,
  keepChats: false,
  seenEpoch: undefined,
  chatSaveFailed: false,
  sessionSaveFailed: false,
};
const research = new ResearchSources({ api: chrome, root: document,
  onChange: () => { if (research.size) { state.browserTask = null; setControl(false); } updateControls(); },
  onRevoke: reason => { if (state.running) stop(); notify(reason); },
});
const messageNodes = new Map();
const themeCards = new Set();
let firstShownMessage = 0;
let scheduledRender = false;
let modelChangeObserved = false;

function notify(text) {
  $('notice-text').textContent = text;
  $('notice').hidden = !text;
}

function post(message) {
  try {
    if (!state.port) throw new Error('The assistant disconnected. Reopen it with ⌘ K to reconnect.');
    state.port.postMessage(message);
    return true;
  } catch (error) {
    notify(error.message);
    finish(`Could not reach the assistant. ${error.message}`);
    return false;
  }
}

function selectedModel() {
  return connectedModel(state.providers, state.selection);
}

function effortLabel(level) {
  return ({ xhigh: 'Extra high' })[level] || level.charAt(0).toUpperCase() + level.slice(1);
}

function selectedSettings(selected = selectedModel()) {
  if (!selected) return { reasoning: '', speed: 'standard' };
  const { provider, model } = selected;
  const saved = state.preferences[`${provider.id}:${model.id}`];
  const levels = model.reasoningEfforts || [];
  const reported = levels.includes(model.defaultReasoningEffort) ? model.defaultReasoningEffort : '';
  const fallback = levels.includes('high') ? 'high' : reported;
  // An older saved "Default" choice means the model's own default level.
  return {
    reasoning: levels.includes(saved?.reasoning) ? saved.reasoning : saved?.reasoning === '' ? reported : fallback,
    speed: model.speeds?.includes('fast') && saved?.speed === 'fast' ? 'fast' : 'standard',
  };
}

function reasoningOptions(model) {
  const levels = model.reasoningEfforts || [];
  if (!levels.length) return [el('p', 'option-note', 'Set by the model')];
  return levels.map((level) => {
    const option = el('label', 'tuning-option');
    const input = Object.assign(el('input'), { type: 'radio', name: 'reasoning', value: level });
    option.append(input, el('span', '', effortLabel(level)));
    if (level === model.defaultReasoningEffort) option.append(el('small', '', 'Default'));
    return option;
  });
}

// Reasoning and speed are radio groups that always describe the selected model.
function renderSettings(selected, running) {
  $('inference-model').textContent = selected ? selected.model.label || selected.model.id : '';
  const settings = selectedSettings(selected);
  const levels = selected?.model.reasoningEfforts || [];
  // Rebuild only when the model changes; typing in the composer calls this often.
  const signature = selected
    ? `${selected.provider.id}:${selected.model.id}:${levels.join(',')}:${selected.model.defaultReasoningEffort ?? ''}` : '';
  if ($('reasoning-options').dataset.signature !== signature) {
    $('reasoning-options').dataset.signature = signature;
    $('reasoning-options').replaceChildren(...(selected ? reasoningOptions(selected.model) : []));
  }
  for (const input of document.querySelectorAll('input[name="reasoning"]')) input.checked = input.value === settings.reasoning;
  $('reasoning-setting').disabled = running || !levels.length;
  const codex = selected?.provider.id === 'codex';
  const fastAvailable = Boolean(selected?.model.speeds?.includes('fast'));
  $('speed-setting').hidden = !codex;
  $('speed-setting').disabled = running || !codex;
  for (const input of document.querySelectorAll('input[name="speed"]')) input.checked = input.value === settings.speed;
  const fast = document.querySelector('input[name="speed"][value="fast"]');
  fast.disabled = !fastAvailable;
  $('speed-fast').title = fastAvailable ? 'Uses more of your Codex allowance' : 'Not available for this model';
  $('speed-note').hidden = !codex || settings.speed !== 'fast';
  // The composer shows the linked settings next to the model name.
  const fastOn = codex && settings.speed === 'fast';
  $('model-effort').textContent = [settings.reasoning ? effortLabel(settings.reasoning) : '', fastOn ? 'Fast' : ''].filter(Boolean).join(', ');
  $('model-effort').dataset.fast = String(fastOn);
}

function saveSettings() {
  const selected = selectedModel();
  if (!selected || state.running) return;
  const reasoning = document.querySelector('input[name="reasoning"]:checked')?.value ?? selectedSettings(selected).reasoning;
  const speed = document.querySelector('input[name="speed"]:checked')?.value || 'standard';
  state.preferences[`${selected.provider.id}:${selected.model.id}`] = {
    reasoning,
    ...(selected.provider.id === 'codex' ? { speed } : {}),
  };
  chrome.storage.local.set({ breezerModelPreferences: state.preferences }).catch(() => notify('Your model preferences could not be saved.'));
  updateControls();
}

function supportsImageGeneration(selected = selectedModel()) {
  return selected?.provider.id === 'codex' && /^gpt-/i.test(selected.model.id);
}

function draftBrowserTask() {
  if (recallOSDraft() || research.size) return '';
  if (state.browserTask === 'image' && !supportsImageGeneration()) return '';
  return state.browserTask ?? detectBrowserTask($('prompt').value, {
    allowSearch: !state.control && !state.attachments.length,
    get allowImage() { return supportsImageGeneration(); },
    get hasImage() { return themeReferenceImages(state.attachments, recentRequestMessages()).length > 0; },
    get hasTheme() { return Boolean(state.messages.findLast(message => message.role === 'assistant')?.themeProposal); },
  });
}

function recallOSDraft() {
  return Boolean(state.recallOS || state.retryMessage?.recallOSOnly);
}

function updateControls() {
  const running = Boolean(state.running);
  const task = BROWSER_TASKS[state.running?.browserTask || draftBrowserTask()];
  const restricted = recallOSDraft();
  document.querySelector('.panel').dataset.running = String(running);
  document.querySelector('.panel').dataset.pageState = state.pageKnown ? 'ready' : 'loading';
  $('send').disabled = state.restoringLook || (!running && ((task !== BROWSER_TASKS.restore && !selectedModel()) || (!$('prompt').value.trim() && !state.attachments.length) || state.readingFiles));
  $('send').dataset.running = String(running);
  $('send').setAttribute('aria-label', running ? 'Stop response' : 'Send message');
  $('send').title = running ? 'Stop response' : 'Send message';
  $('send-arrow').toggleAttribute('hidden', running);
  $('send-stop').hidden = !running;
  $('attach-files').disabled = running || state.readingFiles;
  $('file-input').disabled = running || state.readingFiles;
  document.querySelectorAll('.attachment-remove').forEach(button => { button.disabled = running || state.readingFiles; });
  research.setBusy(running);
  const retryingProfile = state.retryMessage?.recallOSOnly === true;
  const profileChip = $('recallos-draft');
  profileChip.hidden = !restricted;
  profileChip.textContent = retryingProfile ? 'Cancel retry ×' : 'RecallOS profile ×';
  profileChip.setAttribute('aria-label', retryingProfile ? 'Cancel RecallOS retry' : 'Remove RecallOS profile');
  $('recallos-preview').disabled = running || Boolean(state.recallOSRequest);
  $('recallos-attach').disabled = running;
  $('control-toggle').disabled = running || restricted || !state.page || state.page.pdf || research.size > 0;
  $('context-toggle').hidden = restricted || Boolean(task) || research.size > 0 || !state.page;
  $('context-toggle').disabled = running || restricted || !state.page || research.size > 0;
  $('browser-task-open').disabled = running || restricted;
  $('research-open').disabled = running || restricted;
  $('open-chat-tab').hidden = fullChat || !chrome.tabs?.create;
  $('browser-task-image').hidden = !supportsImageGeneration();
  $('browser-task-clear').hidden = !task || (running && task === BROWSER_TASKS.agent);
  $('browser-task-clear').disabled = running;
  $('browser-task-clear').textContent = task ? `${task.label} ×` : '';
  if (task) $('browser-task-clear').setAttribute('aria-label', `Clear ${task.label}`);
  $('control-toggle').setAttribute('aria-pressed', String(state.control));
  $('context-toggle').setAttribute('aria-pressed', String(state.includeContext));
  $('sharing-label').textContent = state.page?.pdf ? 'PDF view' : state.control ? 'Page' : 'Page + screenshot';
  const share = !state.page ? 'unavailable' : state.control ? 'control' : state.includeContext ? 'shared' : 'off';
  $('context-hint').dataset.state = share;
  $('context-hint').textContent = restricted ? 'Page sharing and tools are off for this message.' : task ? task.sharing : !state.pageKnown ? 'Loading current page…' : research.size ? 'Text only · screenshots and control off' : ({ unavailable: 'Chat without sharing this tab', control: 'Page + browser control', shared: state.page?.pdf ? 'Visible PDF only' : 'Page + screenshot', off: 'Page not shared' })[share];
  $('research-label').textContent = research.size ? `${research.size} ${research.size === 1 ? 'source' : 'sources'}` : 'Sources';
  $('research-open').dataset.active = String(research.size > 0);
  $('control-tip').textContent = state.page ? 'Click, type, scroll, and navigate in this tab.' : 'Available on ordinary web pages.';
  $('prompt').placeholder = restricted ? 'Ask about your RecallOS profile…' : task?.placeholder ?? (research.size ? 'Compare, summarize, or ask about your sources…' : state.control ? 'Tell Breezer what to do in this tab…' : state.includeContext ? 'Ask about this page…' : 'Ask anything…');
  const selected = selectedModel();
  if (!selected && !state.discoveryPending) $('prompt').placeholder = 'Draft a message…';
  renderWelcomeStatus(selected);
  document.querySelector('.panel').dataset.accountState = selected ? 'ready' : state.discoveryPending ? 'connecting' : 'signed-out';
  const choice = state.cachedChoice;
  const pendingLabel = choice && choice.provider === state.preferredModel?.provider && choice.model === state.preferredModel.model
    ? choice.label : 'Loading models…';
  $('model-label').textContent = selected ? selected.model.label || selected.model.id : state.discoveryPending ? pendingLabel : 'Accounts';
  $('provider-dot').classList.toggle('connected', Boolean(selected));
  $('model-button').title = selected ? `${providerLabel(selected.provider.id)} · ${selected.model.label || selected.model.id}` : state.discoveryPending ? 'Checking connected accounts' : 'Choose a model';
  $('model-button').disabled = running;
  $('inference-options').hidden = !selected;
  if (running) setModelMenu(false);
  const summarize = document.querySelector('[data-prompt^="Summarize"]');
  if (summarize) {
    summarize.dataset.prompt = research.size ? 'Summarize these selected pages and cite the sources.' : 'Summarize this page. What should I take away from it?';
    summarize.querySelector('span').textContent = research.size ? 'Summarize selected sources' : 'Summarize this page';
  }
  renderSettings(selected, running);
}

// The empty state names whatever is stopping the next message, with one way forward.
function renderWelcomeStatus(selected) {
  let text = '';
  let action = '';
  let showAccounts = false;
  if (!selected && !state.discoveryPending) {
    const connected = state.providers.some((item) => item.available && item.authenticated);
    showAccounts = !connected;
    text = connected ? 'Choose a model to start.' : 'Sign in to Codex or Claude to start.';
    action = connected ? 'Choose a model' : $('welcome-account-steps').open ? 'Refresh accounts' : 'Set up an account';
  } else if (!fullChat && state.pageKnown && !state.page) {
    text = 'Open a web page to summarize it or get help with it. You can still ask anything below.';
  }
  $('welcome-status').hidden = !text;
  $('welcome-status-text').textContent = text;
  $('welcome-account-steps').hidden = !showAccounts;
  $('welcome-action').hidden = !action;
  $('welcome-action').textContent = action;
  $('draft-toggle').hidden = !action;
  document.querySelector('.suggestions').hidden = !selected && !state.discoveryPending || state.pageKnown && !state.page && !research.size;
  document.querySelectorAll('[data-page]').forEach((button) => { button.disabled = button.dataset.control ? research.size > 0 || state.page?.pdf || state.pageKnown && !state.page : !research.size && state.pageKnown && !state.page; });
}

function refreshModels() {
  state.discoveryPending = true;
  updateControls();
  if (!post({ type: 'refresh-models' })) {
    state.discoveryPending = false;
    applyModelSelection(state.preferredModel);
  }
}

function refreshQueuedModel() {
  if (!state.modelRefreshQueued || state.discoveryPending || state.running || !state.port) return;
  state.modelRefreshQueued = false;
  state.selection = null;
  refreshModels();
}

function renderModels() {
  if (PLATFORM === 'windows') {
    const codex = state.providers.find((provider) => provider.id === 'codex');
    const steps = $('welcome-account-steps');
    const instructions = steps.querySelector('[data-provider="codex"]');
    instructions.hidden = typeof codex?.setup !== 'string';
    instructions.querySelector('code').textContent = codex?.setup || '';
    steps.querySelector('[data-account-shell-hint]').textContent = 'Open PowerShell and paste the command. Follow the sign-in prompts, then return here and refresh accounts.';
  }
  renderProviderFilter();
  const focusKey = document.activeElement?.dataset?.modelKey;
  const query = state.modelQuery.trim().toLowerCase();
  const groups = [];
  let matches = 0;
  if (!state.providers.length && state.discoveryPending) {
    groups.push(el('p', 'provider-error', 'Checking your local Codex and Claude accounts…'));
    for (const label of state.previewLabels) {
      if (!label.toLowerCase().includes(query)) continue;
      matches++;
      groups.push(el('span', 'provider-heading', label));
    }
  }
  for (const provider of state.providers) {
    if (state.modelProvider && provider.id !== state.modelProvider) continue;
    const connected = provider.available && provider.authenticated;
    const providerMatch = providerLabel(provider.id).toLowerCase().includes(query);
    const models = (connected ? provider.models || [] : [])
      .filter((model) => providerMatch || `${model.label || ''} ${model.id}`.toLowerCase().includes(query));
    if (query && !models.length && !providerMatch) continue;
    matches += models.length;
    const group = el('div', 'provider-group');
    const heading = el('div', 'provider-heading');
    heading.append(el('span', '', providerLabel(provider.id)));
    group.append(heading);
    for (const model of models) {
      const button = buttonEl('model-option');
      button.dataset.modelKey = `${provider.id}:${model.id}`;
      const isSelected = state.selection?.provider === provider.id && state.selection?.model === model.id;
      button.classList.toggle('selected', isSelected);
      button.disabled = Boolean(state.running);
      button.setAttribute('aria-pressed', String(isSelected));
      button.append(el('span', '', model.label || model.id));
      if (isSelected) {
        const check = el('span', 'model-check', '✓');
        check.setAttribute('aria-hidden', 'true');
        button.append(check);
      }
      button.addEventListener('click', () => {
        const previous = state.preferredModel;
        const choice = { provider: provider.id, model: model.id };
        state.modelRefreshQueued = false;
        applyModelSelection(choice);
        chrome.storage.local.set({ [MODEL_KEY]: choice }).catch(() => {
          if (state.preferredModel === choice) applyModelSelection(previous);
          notify('Your model choice could not be saved.');
        });
        setModelMenu(false);
        $('prompt').focus();
      });
      group.append(button);
    }
    if (provider.error || !connected || !provider.models?.length) {
      group.append(el('p', 'provider-error', connected ? provider.error || 'No eligible models on this account.'
        : provider.available ? 'Connect this account to see its models.' : `${providerLabel(provider.id)} is unavailable on this device.`));
      if (!connected) {
        const connect = buttonEl('account-connect', `Connect ${providerLabel(provider.id)}`);
        connect.addEventListener('click', () => {
          setModelMenu(false);
          $('account-title').textContent = `Connect ${providerLabel(provider.id)}`;
          $('account-instructions').replaceChildren(...[...$('welcome-account-steps').children]
            .filter(node => node.tagName !== 'SUMMARY' && !node.hidden && (!node.dataset.provider || node.dataset.provider === provider.id))
            .map(node => node.cloneNode(true)));
          if (!provider.available) $('account-instructions').querySelector('p').textContent = PLATFORM === 'windows' && provider.error
            ? provider.error : `Make sure ${providerLabel(provider.id)} is installed, then copy this command.`;
          $('account-dialog').showModal();
        });
        group.replaceChildren(connect);
      }
    }
    groups.push(group);
  }
  if (query && !groups.length) groups.push(el('p', 'model-empty', `No models match “${state.modelQuery.trim()}”`));
  $('model-options').replaceChildren(...groups);
  $('model-results').textContent = query ? `${matches} ${matches === 1 ? 'model' : 'models'}` : '';
  if (focusKey) $('model-options').querySelector(`[data-model-key="${CSS.escape(focusKey)}"]`)?.focus();
}

// Filters appear only when more than one provider is reported.
function renderProviderFilter() {
  const filter = $('provider-filter');
  const ids = state.providers.map((provider) => provider.id);
  if (state.modelProvider && !ids.includes(state.modelProvider)) state.modelProvider = '';
  filter.hidden = ids.length < 2;
  const wanted = ['', ...ids].join('|');
  if (filter.dataset.ids !== wanted) {
    filter.dataset.ids = wanted;
    filter.replaceChildren(...['', ...ids].map((id) => {
      const chip = buttonEl('provider-chip', id ? providerLabel(id) : 'All');
      chip.dataset.provider = id;
      chip.addEventListener('click', () => {
        state.modelProvider = id;
        renderModels();
      });
      return chip;
    }));
  }
  for (const chip of filter.children) chip.setAttribute('aria-pressed', String(chip.dataset.provider === state.modelProvider));
}

function applyModelSelection(preferred) {
  state.preferredModel = preferred;
  if (!state.modelRefreshQueued) state.selection = selectModel(state.providers, preferred);
  else if (!state.running) state.selection = null;
  // Another window may have selected a model newer than this catalog.
  if (!state.discoveryPending && !state.modelRefreshQueued) {
    const match = connectedModel(state.providers, preferred);
    const label = match?.model.label || match?.model.id;
    const cached = state.cachedChoice;
    if (cached?.provider !== match?.provider.id || cached?.model !== match?.model.id || cached?.label !== label) {
      state.cachedChoice = rememberModel(chrome, match);
    }
  }
  renderModels();
  updateControls();
}

function acceptProviders(providers) {
  state.discoveryPending = false;
  state.providers = modelProviders(providers);
  if (connectedModel(state.providers, state.preferredModel)) state.modelRefreshQueued = false;
  applyModelSelection(state.preferredModel);
  refreshQueuedModel();
}

function setModelMenu(open, focus = false) {
  const wasOpen = !$('model-menu').hidden;
  $('model-menu').hidden = !open;
  $('model-button').setAttribute('aria-expanded', String(open));
  if (open && !wasOpen) {
    $('copy-work-draft').hidden = !$('prompt').value.trim();
    $('work-note').textContent = 'Opens separately. Nothing is sent.';
    // Each opening starts from the full list.
    state.modelQuery = '';
    state.modelProvider = '';
    $('model-search').value = '';
    renderModels();
  }
  if (open && focus) {
    const options = [...$('model-options').querySelectorAll('.model-option:not(:disabled)')];
    (options.find((item) => item.classList.contains('selected')) || options[0] || $('model-search')).focus();
  }
}

function dismissModelMenu() {
  setModelMenu(false);
  $('model-button').focus();
}

function setPage(page) {
  const revision = ++state.pageRevision;
  const render = (pdf) => {
    if (revision !== state.pageRevision) return;
    state.pageKnown = true;
    state.page = pdf ? { tabId: page.tabId, title: 'Current PDF', pdf: true, url: page.url }
      : page?.url && /^https?:\/\//i.test(page.url) ? page : null;
    if (!state.page) {
      state.includeContext = false;
      setControl(false);
    } else if (state.control && (pdf || page.tabId !== state.controlTabId)) {
      setControl(false);
      notify('Browser control turned off because the active tab changed.');
    }
    let label = pdf ? 'Current PDF' : 'No shareable page';
    if (state.page && !pdf) {
      try { label = page.title || new URL(page.url).hostname; } catch { label = page.title || 'Current page'; }
    }
    $('context-title').textContent = label;
    $('context-toggle').title = pdf ? 'Include the visible part of this PDF with your message'
      : state.page ? `${page.url}\nInclude this page and a screenshot with your message`
      : 'Include the current page and a screenshot with your message';
    updateControls();
  };
  if (Number.isInteger(page?.tabId) && typeof chrome.breezerPrivate?.isCurrentPdf === 'function') {
    chrome.breezerPrivate.isCurrentPdf(page.tabId).then(render, () => render(false));
  } else render(false);
}

// Consent belongs to one tab. It lasts across replies until the user turns it off,
// stops a reply, switches tabs, starts a new conversation, or control fails.
function setControl(on) {
  if (on && (recallOSDraft() || research.size)) return;
  state.control = on && Boolean(state.page) && !state.page.pdf;
  state.controlTabId = state.control ? state.page.tabId : null;
  if (state.control) state.includeContext = true;
}

function applyProfile() {
  const name = state.profile.name.trim();
  $('greeting-name').textContent = name ? `, ${name}` : '';
  $('profile-initial').textContent = (state.profile.name.trim()[0] || 'Y').toLocaleUpperCase();
}

function createMessageArticle(message, index) {
  const article = el('article', `message ${message.role}`);
  article.setAttribute('aria-label', message.role === 'user' ? 'You' : 'Breezer');
  const body = el('div', 'message-body');
  if (message.role === 'assistant') {
    const heading = el('div', 'assistant-heading');
    if (index !== state.messages.findIndex(item => item.role === 'assistant')) heading.classList.add('sr-only');
    const logo = el('span', 'brand-mark');
    logo.innerHTML = '<svg aria-hidden="true"><use href="#wind"/></svg>';
    heading.append(logo, el('span', '', 'Breezer'));
    article.append(heading);
    if (message.text) renderMessage(body, message.text, renderReplyWidget);
    else {
      const thinking = el('div', 'thinking');
      thinking.setAttribute('aria-label', 'Thinking');
      thinking.append(el('span'), el('span'), el('span'));
      body.append(thinking);
    }
  } else body.textContent = message.text;
  decorateReply(body, message);
  if (message.role === 'user' && message.text) {
    const prompt = el('div', 'sent-prompt');
    prompt.append(body, copyPromptButton(body));
    article.append(prompt);
  } else article.append(body);
  if (message.themeProposal) themeCards.add(renderThemeProposal(article, message.themeProposal));
  if (message.stats) renderStats(body, message.stats);
  if (message.attachments?.length) article.append(el('div', 'message-meta', message.attachments.map(file => file.name).join(', ')));
  if (message.contextTitle) {
    const meta = el('div', 'message-meta context-meta');
    let previousUser;
    for (let i = index - 1; i >= 0; i--) {
      if (state.messages[i].role === 'user') { previousUser = state.messages[i]; break; }
    }
    const repeatedContext = message.role === 'user' && message.contextTitle === previousUser?.contextTitle && !Array.isArray(message.sourceMetadata);
    if (repeatedContext) { meta.classList.add('sr-only'); article.title = `Included context: ${message.contextTitle}`; }
    meta.textContent = message.contextTitle;
    if (Array.isArray(message.sourceMetadata)) renderSourceMetadata(meta, message.sourceMetadata);
    article.append(meta);
  }
  return { article, body };
}

// Saved and just-finished replies get the same links, images, previews and sources.
function decorateReply(body, message) {
  linkResearchCitations(body, message.citations);
  if (message.generatedImage) appendGeneratedImage(body, message.generatedImage);
  if (message.previews) {
    renderSourcePreviews(body, message.previews);
    appendImageGallery(body, message.previews);
    appendSearchFallback(body, message.previews);
  }
  if (message.citations) renderSearchSources(body, message.citations);
}

function appendMessage(message) {
  const index = state.messages.push(message) - 1;
  const { article, body } = createMessageArticle(message, index);
  $('live-messages').append(article);
  messageNodes.set(message.id, body);
  $('welcome').hidden = true;
}

function prependSavedMessages(end) {
  let start = Math.max(0, end - SAVED_MESSAGE_BATCH);
  if (state.messages[start]?.role === 'assistant' && state.messages[start - 1]?.role === 'user') start--;
  const batch = document.createDocumentFragment();
  for (let index = start; index < end; index++) {
    const message = state.messages[index];
    const { article, body } = createMessageArticle(message, index);
    if (!messageNodes.has(message.id)) messageNodes.set(message.id, body);
    batch.append(article);
  }
  $('saved-messages').prepend(batch);
  $('welcome').hidden = true;
  firstShownMessage = start;
  $('load-older-messages').hidden = start === 0;
}

$('load-older-messages').addEventListener('click', () => {
  const scroller = $('conversation');
  const anchor = $('saved-messages').firstElementChild;
  const top = anchor.getBoundingClientRect().top;
  const hadFocus = document.activeElement === $('load-older-messages');
  const previousStart = firstShownMessage;
  prependSavedMessages(previousStart);
  // Measure the existing article so we also account for the button disappearing.
  const shift = anchor.getBoundingClientRect().top - top;
  scroller.scrollTop += shift;
  if (hadFocus) {
    anchor.tabIndex = -1;
    anchor.focus({ preventScroll: true });
  }
  $('announcer').textContent = `${previousStart - firstShownMessage} older messages loaded.${firstShownMessage ? '' : ' Start of conversation.'}`;
});

function renderStats(body, { windowTabCount, totalTabCount, browserMemory, systemMemory }) {
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const count = value => value === null ? 'Unavailable' : number.format(value);
  const memory = bytes => {
    if (bytes === null) return 'Unavailable';
    const unit = bytes >= 1024 ** 3 ? 'GiB' : 'MiB';
    return `${number.format(bytes / 1024 ** (unit === 'GiB' ? 3 : 2))} ${unit}`;
  };
  const footprint = browserMemory.footprintBytes;
  const available = systemMemory.availableBytes;
  const total = systemMemory.totalBytes;
  const rows = [
    ['Tabs in this window', count(windowTabCount)],
    ['Tabs in all regular windows', count(totalTabCount)],
    ['Breezer memory', memory(footprint) + (footprint !== null && !browserMemory.sampleComplete ? ' (partial)' : '')],
    ['System RAM available', available !== null && total !== null ? `${memory(available)} of ${memory(total)}` : memory(available)],
  ];
  if (available === null && total !== null) rows.push(['System RAM total', memory(total)]);
  const stats = el('dl', 'browser-stats');
  stats.setAttribute('aria-label', 'Measured browser stats');
  for (const [label, value] of rows) stats.append(el('dt', '', label), el('dd', '', value));
  body.before(stats);
}

function selectText(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function copyPromptButton(body) {
  const button = buttonEl('icon-button copy-prompt');
  button.setAttribute('aria-label', 'Copy prompt');
  button.title = 'Copy prompt';
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  const path = document.createElementNS(namespace, 'path');
  const copy = 'M8 6V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z';
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', copy);
  icon.append(path);
  button.append(icon);
  let reset;
  button.addEventListener('click', async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(body.textContent);
      path.setAttribute('d', 'm5 12 4 4L19 6');
      $('announcer').textContent = 'Prompt copied.';
      reset = setTimeout(() => { path.setAttribute('d', copy); }, 1600);
    } catch {
      selectText(body);
      path.setAttribute('d', copy);
      notify('Prompt selected. Use your keyboard to copy it.');
    }
  });
  return button;
}

function linkResearchCitations(body, sources) {
  // Decorate completed research replies without changing the shared stream parser.
  if (!sources?.length) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('code, pre, a')) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parts = []; let start = 0;
    for (const match of node.textContent.matchAll(/\[([SW])(\d+)\]/g)) {
      const source = sources.find(source => source.sourceId === match[1] + match[2]);
      const url = readableSourceURL(source?.url);
      if (!url) continue;
      const between = node.textContent.slice(start, match.index);
      parts.push(document.createTextNode(parts.length && !between.trim() ? ', ' : between));
      const link = el('a', 'citation', `Source ${match[2]}`);
      link.href = url.href;
      link.title = [source.title, source.site].filter(Boolean).join(' · ') || link.textContent;
      link.target = '_blank'; link.rel = 'noopener noreferrer';
      parts.push(link); start = match.index + match[0].length;
    }
    if (parts.length) node.replaceWith(...parts, document.createTextNode(node.textContent.slice(start)));
  }
}

function renderSourceMetadata(meta, sources) {
  meta.classList.remove('sr-only');
  const unavailable = sources.filter(source => source.status !== 'available').length;
  const details = el('details', 'source-details');
  details.open = unavailable > 0;
  details.append(el('summary', '', `${sources.length} sources${unavailable ? ` · ${unavailable} unavailable` : ''}`));
  const list = el('ul');
  for (const source of sources) {
    const row = el('li');
    row.dataset.state = source.status;
    const title = el('span', 'source-title', `${source.sourceId.slice(1)} · ${source.title || 'Source'}`);
    title.title = source.url;
    row.append(title, el('small', '', source.status === 'available'
      ? `${source.capturedCharacters} characters${source.truncated ? ' · Truncated' : ''}`
      : `Unavailable · ${source.error}`));
    list.append(row);
  }
  details.append(list);
  if (unavailable) {
    const review = buttonEl('review-sources', 'Review source tabs');
    review.addEventListener('click', () => void research.open());
    details.append(review);
  }
  meta.replaceChildren(details);
}

function recentMessages(limit) {
  const messages = [];
  for (let index = state.messages.length - 1; index >= 0 && messages.length < limit; index--) {
    const message = state.messages[index];
    if (message.text) messages.push(message);
  }
  return messages.reverse();
}

function recentRequestMessages() {
  return recentMessages(30).filter(message => !message.localOnly && !message.recallOSOnly && !message.superseded && message !== state.retryMessage);
}

// Retried files are included once, with their most recent message.
function requestHistory() {
  const seen = new Set(state.attachments.map(file => JSON.stringify(file)));
  return recentRequestMessages().reverse().map(({ role, text: content, attachments }) => {
    const files = (attachments || []).filter(file => {
      const key = JSON.stringify(file);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { role, content, ...(files.length ? { attachments: files } : {}) };
  }).reverse();
}

// Full-page chats are saved so they can be reopened. Sidebar chats are saved only
// while Recent conversations can list them. Private windows save nothing.
function keepsChat() {
  return Boolean(state.chatId) && state.keepChats && chrome.extension?.inIncognitoContext !== true;
}

function archiveConversation(messages) {
  if (!messages.length || !keepsChat()) return;
  saveChat(chrome, { id: state.chatId, epoch: state.chatEpoch, messages }).catch(() => {
    if (state.chatSaveFailed) return;
    state.chatSaveFailed = true;
    notify('This chat couldn’t be saved for later.');
  });
}

// Each New Tab question, New chat and sidebar conversation has its own identity.
// The history entry remembers it, so Back, reload and a restored tab agree.
function setChatId(id, opened = false) {
  state.chatId = id;
  state.openedChat = opened;
  if (fullChat) globalThis.history?.replaceState({ breezerChat: id, ...(opened ? { opened: true } : {}) }, '');
}

function saveConversation(completedId, active = true) {
  const messages = recentMessages(60);
  // Every window shares the 10 MB session quota. Keep the newest images within
  // a budget; older messages keep their text and text files.
  let imageBytes = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const { generatedImage, attachments, themeProposal } = messages[index];
    // A dropped theme image leaves the rest of the proposal, which still applies.
    if (themeProposal?.image) {
      imageBytes += themeProposal.image.length;
      if (imageBytes > STORED_IMAGE_BUDGET) {
        const { image, ...rest } = themeProposal;
        messages[index] = { ...messages[index], themeProposal: rest };
      }
    }
    if (generatedImage) {
      imageBytes += generatedImage.length;
      if (imageBytes > STORED_IMAGE_BUDGET) {
        messages[index] = { ...messages[index] };
        delete messages[index].generatedImage;
      }
    }
    if (attachments?.some(file => file.image)) {
      const kept = attachments.filter(file => !file.image || (imageBytes += file.image.length) <= STORED_IMAGE_BUDGET);
      if (kept.length !== attachments.length) messages[index] = { ...messages[index], attachments: kept };
    }
  }
  if (messages.length && active) messages.at(-1).lastActivity = Date.now();
  archiveConversation(messages);
  return chrome.storage.session.set({ [state.sessionKey]: messages, ...(state.chatId ? { [state.chatIdKey]: state.chatId } : {}) }).then(() => {
    state.sessionSaveFailed = false;
    if (completedId && state.port) post({ type: 'turn-saved', id: completedId });
  }).catch(() => {
    if (state.sessionSaveFailed) return;
    state.sessionSaveFailed = true;
    notify('Breezer couldn’t save this conversation. Close other assistant windows or start a new chat.');
  });
}

function scrollToBottom() {
  $('conversation').scrollTop = $('conversation').scrollHeight;
}

function renderDelta() {
  if (scheduledRender) return;
  scheduledRender = true;
  requestAnimationFrame(() => {
    scheduledRender = false;
    const message = state.running?.message;
    const body = message && messageNodes.get(message.id);
    if (!body) return;
    const scroller = $('conversation');
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100;
    const run = state.running;
    run.renderer ||= createMessageStream(body);
    run.renderer.append(message.text.slice(run.renderedLength || 0));
    run.renderedLength = message.text.length;
    if (atBottom) scrollToBottom();
  });
}

// A failed or empty reply can be reused, but only by putting it back in the composer.
// Nothing is resent, and browser control stays off until the user turns it on again.
function offerRetry(run, failed = true) {
  const body = run && messageNodes.get(run.assistantId);
  const original = run && state.messages.find((item) => item.id === run.id);
  if (!body || !original || body.parentElement.querySelector('.retry-button')) return;
  const article = body.parentElement;
  article.classList.toggle('failed', failed);
  const button = buttonEl('retry-button', 'Edit and resend');
  button.addEventListener('click', () => {
    if (state.running) return;
    if (state.retryMessage?.recallOSOnly) return notify('Cancel the current RecallOS retry before editing another message.');
    const prompt = $('prompt');
    if (prompt.value.trim() && prompt.value.trim() !== original.text) {
      notify('Your draft is still in the message box. Send or clear it first, then choose Edit and resend.');
      prompt.focus();
      return;
    }
    if (state.attachments.length || state.readingFiles) return notify('Send or remove your attached draft files first.');
    state.retryMessage = original;
    if (original.recallOSOnly) {
      state.recallOS = null;
      state.includeContext = false;
      setControl(false);
    }
    if (run.browserTask || original.recallOSOnly) research.clear();
    state.browserTask = run.browserTask || '';
    state.attachments = [...(original.attachments || [])];
    renderAttachments();
    prompt.value = original.text;
    resizePrompt();
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    if (original.recallOSOnly) reviewRecallOSRetry();
    if (run.control && run.browserTask !== 'agent' && !state.control) notify('Browser control is off. Turn it on again before sending if Breezer should act in this tab.');
  });
  article.append(button);
  button.scrollIntoView({ block: 'nearest' });
}

function activityLabel(label) {
  const sharing = state.running?.browserTask === 'agent' ? '' : BROWSER_TASKS[state.running?.browserTask]?.label ?? (state.control ? 'Browser control' : research.size ? 'Source tabs' : state.includeContext ? state.page?.pdf ? 'PDF view' : 'Page + screenshot' : '');
  const activity = $('activity-label');
  activity.textContent = sharing ? `${sharing} · ${label}` : label;
  if (fullChat && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    activity.animate([{ opacity: .4, transform: 'translateY(2px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 200, easing: 'ease-out' });
  }
}

function startActivity() {
  const run = state.running;
  $('activity').hidden = false;
  activityLabel(run.browserTask === 'image' ? 'Creating your image' : run.control ? 'Getting ready to help' : 'Thinking');
  updateControls();
}

function mountProgress(node) {
  const body = messageNodes.get(state.running.assistantId);
  if (!body || node.parentNode === body.parentNode) return;
  const conversation = $('conversation');
  const following = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 100;
  body.before(node);
  if (following) requestAnimationFrame(scrollToBottom);
}

function siteLogo({ site, icon }) {
  const badge = el('span', 'site-logo', site[0]?.toUpperCase());
  badge.title = site;
  badge.setAttribute('aria-label', site);
  const image = el('img');
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  const source = searchIcon(icon);
  image.onload = () => badge.replaceChildren(image);
  if (source) {
    image.crossOrigin = 'anonymous';
    image.src = source;
  } else if (site.length <= 253 && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(site) && !/\.(test|invalid|localhost|local|internal)$/i.test(site)) {
    // Only public result hostnames go to the icon service. Never send
    // a tab title, query string, URL path, referrer, or credentials.
    void fetch('https://icons.duckduckgo.com/ip3/' + site + '.ico', {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(3000),
    }).then(async response => {
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) return;
      const blob = await response.blob();
      if (blob.size > 65536 || !badge.isConnected) return;
      const url = URL.createObjectURL(blob);
      try { image.src = url; await image.decode(); }
      finally { URL.revokeObjectURL(url); }
    }).catch(() => {});
  }
  return badge;
}

function searchProgress(message) {
  const progress = $('search-progress');
  state.running.searching = true;
  state.running.searchWritten = false;
  mountProgress(progress);
  const { sites, queries, label } = message;
  const count = sites.length;
  const total = count === 1 ? '1 site' : count + ' sites';
  const headline = label === 'Wikipedia only' ? 'Checking Wikipedia · limited results'
    : label === 'No results' ? 'No results found'
      : count ? 'Searching ' + total + '…' : label === 'Searching' ? 'Searching the web…' : label;
  progress.querySelector('strong').textContent = headline;
  const logos = progress.querySelector('.site-logos');
  for (const site of sites.slice(logos.childElementCount, 5)) logos.append(siteLogo(site));
  progress.querySelector('.search-queries').replaceChildren(...queries.map(query => el('bdi', '', query)));
  displaySites(progress, sites);
  progress.hidden = false;
}

function displaySites(container, sites) {
  const list = container.querySelector('.site-list');
  const signature = JSON.stringify(sites);
  if (list.dataset.sites === signature) return;
  list.dataset.sites = signature;
  list.replaceChildren(...sites.map(({ site, selected, title, number }) => {
    const label = document.createElement('bdi');
    label.textContent = number ? number + ' · ' + (title || site) : site;
    label.title = site;
    if (selected) label.setAttribute('aria-current', 'page');
    return label;
  }));
  const current = list.querySelector('[aria-current]');
  if (current && (current.offsetLeft < list.scrollLeft ||
      current.offsetLeft + current.offsetWidth > list.scrollLeft + list.clientWidth)) list.scrollLeft = current.offsetLeft;
}

function showPreview(frame) {
  const visible = frame?.image?.startsWith('data:image/jpeg;base64,') === true;
  $('browser-preview').hidden = !visible;
  displaySites($('browser-preview'), visible && frame.tabs?.length > 1 ? frame.tabs : []);
  $('preview-site').textContent = visible ? frame.site : '';
  if (visible) $('preview-frame').src = frame.image;
  else $('preview-frame').removeAttribute('src');
}

function finish(label, keepControl = false, completedId) {
  const active = Boolean(state.running);
  if (state.running) {
    state.running.renderer?.dispose();
    state.running.renderer = null;
    const message = state.running.message;
    const body = message && messageNodes.get(message.id);
    if (message) {
      message.text ||= label || 'Response stopped.';
      renderMessage(body, message.text, renderReplyWidget);
      decorateReply(body, message);
    }
    if (message?.themeProposal) {
      const conversation = $('conversation');
      const followsReply = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 100;
      themeCards.add(renderThemeProposal(body.parentElement, message.themeProposal));
      if (followsReply) scrollToBottom();
    }
    state.running.message = null;
  }
  if (state.running?.searching) {
    const progress = $('search-progress');
    progress.hidden = true;
    progress.open = false;
    progress.querySelector('.search-queries').replaceChildren();
    progress.querySelector('.site-logos').replaceChildren();
    displaySites(progress, []);
    $('activity').before(progress);
  }
  if (state.running?.preview) {
    showPreview();
    $('activity').before($('browser-preview'));
  }
  state.running = null;
  if (!keepControl) setControl(false);
  $('activity').hidden = true;
  updateControls();
  // A dropped connection is not activity, so it must not extend the seven days.
  saveConversation(completedId, active);
  refreshQueuedModel();
  // The stop button turns into a disabled send button; keep keyboard focus in the composer.
  if (document.activeElement === $('send') || document.activeElement === document.body) $('prompt').focus();
}

function stop() {
  if (!state.running) return;
  const run = state.running;
  const replied = Boolean(run.message.text);
  post({ type: 'cancel', id: run.id });
  finish('Stopped.', false, run.submitted && !run.control ? run.id : undefined);
  if (!replied) offerRetry(run, false);
}

// The reason is shown in the reply itself, so it is only announced, not repeated in the notice bar.
function fail(reason, label, completedId) {
  const run = state.running;
  notify('');
  $('announcer').textContent = label;
  finish(label, false, completedId);
  const body = run && messageNodes.get(run.assistantId);
  if (body && reason && !label.includes(reason)) {
    const details = el('details', 'error-details');
    details.append(el('summary', '', 'Error details'), el('p', '', reason));
    body.parentElement.append(details);
  }
  offerRetry(run);
}

function providerFailureSummary(reason) {
  if (/rate[ _-]*limit|quota|usage limit|\b429\b/i.test(reason)) return 'Your account has reached a provider limit. Wait for it to reset before retrying.';
  if (/unauthori[sz]ed|authentication|not signed in|sign[ -]in|\b401\b/i.test(reason)) return 'The provider could not verify your account. Check its sign-in, then try again.';
  if (/timed? out|timeout|deadline exceeded/i.test(reason)) return 'The provider took too long to reply. Try again.';
  if (/ECONNREFUSED|ENETUNREACH|network error|connection (?:failed|closed|refused)|fetch failed/i.test(reason)) return 'The connection to your provider failed. Check your connection, then try again.';
  return 'The assistant could not complete this response. You can edit your message and try again.';
}

function revealPanel() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelector('.panel').animate(
    [{ transform: 'translateX(2px)' }, { transform: 'translateX(0)' }],
    { duration: 120, easing: 'ease-out' },
  );
}

async function send(automatic = false) {
  if (state.running) return stop();
  if (state.readingFiles || state.restoringLook || (automatic && state.recallOS)) return;
  const recallOS = state.recallOS;
  if (!recallOS && state.retryMessage?.recallOSOnly) {
    if (!automatic) reviewRecallOSRetry();
    return;
  }
  if (state.browserTask && research.size) {
    notify('Clear source tabs before sending a browser tools request.');
    return;
  }
  const browserTask = draftBrowserTask();
  const allowAutomaticSearch = state.browserTask !== '' && $('auto-search').checked;
  if (browserTask === 'restore') {
    if (!consumeNewTabDraft(automatic)) return;
    state.restoringLook = true;
    updateControls();
    try {
      const { restored } = await restorePreviousLook();
      $('prompt').value = '';
      notify(restored ? 'Restored your previous look.' : 'There’s no previous look to restore.');
    } catch (error) { notify(error.message); }
    finally { state.restoringLook = false; resizePrompt(); }
    return;
  }
  const includeContext = !recallOS && !fullChat && !browserTask && !research.size && state.includeContext;
  const control = !recallOS && !fullChat && !browserTask && !research.size && state.control;
  const tabId = state.page?.tabId;
  // Consent covers the page the chip shows, not whatever this tab loads next.
  const pageUrl = state.page?.url;
  const text = $('prompt').value.trim() || (state.attachments.length ? 'Review the attached files.' : '');
  const selected = selectedModel();
  if (text && !selected) {
    const connected = state.providers.some((item) => item.available && item.authenticated);
    notify(state.discoveryPending ? 'Still checking your Codex and Claude accounts. Send again in a moment.'
      : connected ? 'Choose a connected model to send this message.' : '');
    if (!state.discoveryPending) setModelMenu(true, true);
    return;
  }
  if (!text) return;
  if (browserTask === 'search' && state.attachments.length) {
    notify('Remove the attachments before searching the web.');
    return;
  }
  if (browserTask === 'image' && (!$('prompt').value.trim() || state.attachments.length || text.length > 4_000)) {
    notify('Enter an image prompt of up to 4,000 characters and remove any attachments.');
    return;
  }
  if (!consumeNewTabDraft(automatic)) return;
  const settings = selectedSettings(selected);
  setModelMenu(false);
  notify('');
  $('announcer').textContent = '';
  const id = crypto.randomUUID();
  const assistantId = `${id}-reply`;
  if (state.retryMessage) state.retryMessage.superseded = true;
  state.retryMessage = null;
  state.browserTask = null;
  const history = ['image', 'search'].includes(browserTask) ? [] : requestHistory();
  if (browserTask === 'theme') {
    const previous = state.messages.findLast(message => message.themeProposal)?.themeProposal;
    if (previous) history.push({ role: 'assistant', content: `Previous theme proposal (design data):\n${previous.name} ${previous.theme} ${previous.colorMode}\n${previous.image ? 'Uses an attached image as the background.\n' : ''}${previous.html || ''}` });
  }
  const userMessage = { id, role: 'user', text, attachments: state.attachments, contextTitle: recallOS ? `RecallOS profile (${recallOS.domain})` : BROWSER_TASKS[browserTask]?.label ?? (research.size ? [...research.selected.values()].map((tab, index) => `[S${index + 1}] ${maskSecrets(tab.title)}`).join(' · ') : includeContext ? state.page?.title || 'Current page' : '') };
  const assistantMessage = { id: assistantId, role: 'assistant', text: '' };
  if (recallOS) userMessage.recallOSOnly = assistantMessage.recallOSOnly = true;
  appendMessage(userMessage);
  appendMessage(assistantMessage);
  state.running = {
    id, assistantId, browserTask, control: control || browserTask === 'agent',
    ...(browserTask === 'theme' ? { themeImages: themeReferenceImages(state.attachments, history).map(file => file.image) } : {}),
    // Resolve once while messages only append; retain first-match behavior for duplicate IDs.
    message: state.messages.find((item) => item.id === assistantId),
  };
  state.attachments = [];
  state.recallOS = null;
  renderAttachments();
  $('prompt').value = '';
  resizePrompt();
  startActivity();
  scrollToBottom();
  // The question survives even if this page closes before the reply.
  saveConversation();
  let sources, pdfView;
  if (research.size && !recallOS) {
    // Start before awaiting anything so native sees the user's send gesture.
    post({ type: 'research-begin', id, sources: [...research.selected.values()].map(tab => ({ tabId: tab.tabId, documentId: tab.documentId, expectedUrl: tab.url })) });
    const capture = research.capture();
    try {
      sources = await capture;
      if (state.running?.id !== id) return;
      research.markUnavailable(sources);
      const summary = sources.map(source => `[${source.sourceId}] ${source.title || 'Source'} (${source.url}): ${source.status === 'available' ? `${source.capturedCharacters} characters${source.truncated ? ', truncated' : ''}` : source.error}`).join('\n');
      userMessage.contextTitle = summary;
      userMessage.sourceMetadata = sources.map(({ sourceId, title, url, status, capturedCharacters, truncated, error }) => ({ sourceId, title, url, status, capturedCharacters, truncated, error }));
      assistantMessage.citations = userMessage.sourceMetadata;
      const meta = messageNodes.get(id)?.closest('.message').querySelector('.context-meta');
      if (meta) renderSourceMetadata(meta, userMessage.sourceMetadata);
      if (!sources.some(source => source.status === 'available' && source.text)) throw new Error('No selected source text is available. Select loaded tabs and try again.');
    } catch (error) {
      if (state.running?.id === id) fail(error.message, `Could not read selected sources. ${error.message}`);
      return;
    }
  } else if (includeContext || control) {
    try {
      // Start both eligible capture paths in the original Send gesture. The
      // native PDF path captures only this document's visible surface.
      const expectsPdf = state.page?.pdf;
      const pdf = !control && typeof chrome.breezerPrivate?.captureCurrentPdfContext === 'function'
        ? chrome.breezerPrivate.captureCurrentPdfContext(tabId) : null;
      const allowed = !expectsPdf
        ? chrome.breezerPrivate.authorizeCurrentPage().catch(() => false) : false;
      const captured = await pdf;
      if (state.running?.id !== id) return;
      if (captured?.isPdf) {
        // The chip showed a web page; a PDF that replaced it needs a new Send.
        if (!expectsPdf) throw new Error('The page changed. Send again from the page you want to share.');
        if (!captured.imageDataUrl) throw new Error('Scroll to the PDF content and try again.');
        pdfView = captured.imageDataUrl;
      } else if (!await allowed) {
        throw new Error(expectsPdf ? 'The PDF changed. Open its page and try again.' : 'This tab cannot be shared. Send without page context or attach a file.');
      }
      if (state.running?.id !== id) return;
    } catch (error) {
      if (state.running?.id !== id) return;
      fail(error.message, `Could not access this page. ${error.message}`);
      return;
    }
  }
  const sent = post({
    type: 'chat', id, provider: selected.provider.id, model: selected.model.id,
    ...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
    ...(selected.provider.id === 'codex' ? { speed: settings.speed } : {}),
    message: text,
    ...(browserTask === 'search' ? {} : { attachments: userMessage.attachments, history, profile: state.profile }),
    contextTitle: userMessage.contextTitle, includeContext, control,
    ...(includeContext || control ? { tabId, ...(pageUrl ? { pageUrl } : {}) } : {}),
    ...(!browserTask && !includeContext && !control && !recallOS && !sources && !userMessage.attachments.length &&
      allowAutomaticSearch ? { autoSearch: true } : {}),
    ...(browserTask ? { browserTask } : {}),
    ...(recallOS ? { recallOS } : {}),
    ...(sources ? { researchSources: sources } : {}),
    ...(pdfView ? { pdfView } : {}),
  });
  if (sent && state.running?.id === id) state.running.submitted = true;
  if (!sent) offerRetry({ id, assistantId, browserTask, control: false });
}

function restoreTurn({ id, user, text, browserTask, terminal, themeImage, stats }) {
  const assistantId = `${id}-reply`;
  if (state.running?.id === id) {
    if (stats) receive({ type: 'browser-stats', id, stats });
    state.running.message.text = text;
    renderDelta();
  } else {
    if (state.running) return;
    const index = state.messages.findIndex(message => message.id === assistantId);
    if (index !== -1) {
      // The worker saved this reply after its page closed. Restore it in full.
      if (!terminal || !state.messages[index]?.unread) {
        if (terminal) post({ type: 'turn-saved', id });
        return;
      }
      state.messages.splice(index, 1);
      messageNodes.get(assistantId)?.closest('.message').remove();
      messageNodes.delete(assistantId);
      if (index < firstShownMessage) {
        firstShownMessage--;
        $('load-older-messages').hidden = firstShownMessage === 0;
      }
    }
    const message = { id: assistantId, role: 'assistant', text: '', citations: user.sourceMetadata, stats };
    if (user.recallOSOnly) message.recallOSOnly = true;
    if (!state.messages.some(item => item.id === id)) appendMessage(user);
    appendMessage(message);
    message.text = text;
    setControl(false);
    state.running = { id, assistantId, browserTask, control: false, submitted: true, message };
    startActivity();
    if (text && !terminal) renderDelta();
    scrollToBottom();
  }
  if (terminal) receive({ ...terminal, themeImage });
}

function receive(message) {
  if (message.type === 'recallos-preview-result') return acceptRecallOSPreview(message);
  if (message.type === 'turn-state') return restoreTurn(message);
  if (message.type === 'research-invalidated') { research.invalidate(message.tabId, message.reason, !state.running?.submitted); return; }
  if (message.type === 'model-preview' && state.discoveryPending && !state.providers.length) {
    state.previewLabels = message.labels;
    if (!$('model-menu').hidden) renderModels();
    return;
  }
  if (message.type === 'status') {
    state.previewLabels = [];
    acceptProviders(message.providers);
    sendNewTabDraft();
    return;
  }
  if (message.type === 'context') return setPage(message.context);
  if (message.id && message.id !== state.running?.id) return;
  if (message.type === 'search-progress' && state.running && message.id === state.running.id) {
    searchProgress(message);
    return;
  }
  if (message.type === 'browser-preview') {
    if (state.running?.control && message.id === state.running.id) {
      if (message.image) {
        mountProgress($('browser-preview'));
        state.running.preview = true;
      }
      showPreview(message);
    }
    return;
  }
  if (message.type === 'browser-stats' && state.running && !state.running.message.stats) {
    state.running.message.stats = message.stats;
    renderStats(messageNodes.get(state.running.assistantId), message.stats);
    scrollToBottom();
  } else if (message.type === 'error') {
    const discoveryFailed = state.discoveryPending && !message.id;
    state.discoveryPending = false;
    const reason = typeof message.error === 'string' ? message.error : 'The provider ended the reply without a reason.';
    if (discoveryFailed) {
      state.previewLabels = [];
      keepNewTabDraft();
      state.modelRefreshQueued = false;
      applyModelSelection(state.preferredModel);
    }
    // Only an error for the running turn ends it; others (context, models) are notices.
    if (!state.running || message.id !== state.running.id) return notify(reason);
    const completedId = state.running.submitted && !state.running.control ? message.id : undefined;
    if (message.source === 'theme') state.running.message.text = '';
    fail(reason, ['theme', 'image', 'recallos'].includes(message.source) ? reason
      : message.source === 'browser-control' ? 'Browser control stopped.' : providerFailureSummary(reason), completedId);
  } else if (message.type === 'delta' && state.running) {
    const reply = state.running.message;
    if (message.text && state.running.searching && !state.running.searchWritten) {
      state.running.searchWritten = true;
      const progress = $('search-progress');
      const count = progress.querySelector('.site-list').childElementCount;
      const status = progress.querySelector('strong');
      if (count && status.textContent.startsWith('Searching')) status.textContent = 'Searched ' + count + (count === 1 ? ' site' : ' sites');
    }
    if (fullChat && !reply.text && message.text) activityLabel('Writing…');
    reply.text += message.text || '';
    renderDelta();
  } else if (message.type === 'replace' && state.running && typeof message.text === 'string' && Number.isInteger(message.remove) && message.remove >= 0) {
    // Swap the streamed text of this step for the provider's final output, then redraw the reply.
    const run = state.running;
    const reply = run.message;
    reply.text = reply.text.slice(0, Math.max(0, reply.text.length - message.remove)) + message.text;
    run.renderer?.dispose();
    run.renderer = null;
    run.renderedLength = 0;
    renderDelta();
  } else if (message.type === 'complete') {
    const run = state.running;
    if (!run) return;
    const completedId = run.submitted && !run.control ? run.id : undefined;
    const empty = run && !run.message.text;
    const hasSourcePreviews = !message.cancelled && Array.isArray(message.previews) && message.previews.length > 0;
    if (hasSourcePreviews) run.message.previews = message.previews;
    if (!message.cancelled && Array.isArray(message.citations)) run.message.citations = message.citations;
    if (!message.cancelled && run.browserTask === 'theme' && message.themeProposal) {
      try {
        const { name, theme, colorMode, html, imageAttachment } = message.themeProposal;
        const image = message.themeImage ?? run.themeImages?.[imageAttachment - 1];
        if (imageAttachment !== undefined && (!Number.isInteger(imageAttachment) || !image)) {
          throw new Error('This theme referred to an image that wasn’t attached.');
        }
        run.message.themeProposal = normalizeThemeProposal({ name, theme, colorMode, html, image });
      }
      catch (error) { return fail(error.message, 'Breezer could not preview this theme.', completedId); }
    }
    const hasImage = !message.cancelled && run.browserTask === 'image' && validGeneratedImage(message.generatedImage);
    if (hasImage) {
      run.message.generatedImage = message.generatedImage;
      run.message.text ||= 'Image created.';
    }
    const hasPreview = Boolean(run.message?.themeProposal);
    const hasSearchResults = (run.browserTask === 'search' || run.searching) && Boolean(run.message.citations?.length);
    const hasSearchFallback = hasSourcePreviews && message.previews.some(preview => preview?.kind === 'search-fallback');
    const hasResult = hasImage || hasPreview || hasSourcePreviews || hasSearchResults || Boolean(run.message.stats);
    const emptyReply = hasPreview ? 'Theme ready to preview.'
      : hasSearchResults ? 'Search results'
        : hasSearchFallback ? 'Open the search in a tab to continue.'
          : hasSourcePreviews ? 'Source previews'
            : hasResult ? 'Browser stats measured.' : 'The provider returned no response.';
    finish(message.cancelled ? 'Stopped.' : emptyReply, !message.cancelled, completedId);
    if (empty && !message.cancelled && !hasResult) offerRetry(run);
  }
  else if (message.type === 'activity' && state.running) {
    $('activity').hidden = !message.active;
    activityLabel(message.label || 'Working in this tab');
  }
}

function resizePrompt() {
  $('prompt').style.height = 'auto';
  $('prompt').style.height = `${Math.min(160, Math.max(24, $('prompt').scrollHeight))}px`;
  updateControls();
}

function renderAttachments() {
  $('attachment-list').replaceChildren(...state.attachments.map((file, index) => {
    const chip = el('div', 'attachment-chip');
    const label = el('span', '', file.name);
    label.title = file.name;
    const remove = buttonEl('attachment-remove', '×');
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    remove.addEventListener('click', () => {
      state.attachments.splice(index, 1);
      renderAttachments();
      updateControls();
    });
    chip.append(label, remove);
    return chip;
  }));
}

async function attachFiles(files, { pasted = false } = {}) {
  if (state.running || state.readingFiles) return;
  const generation = state.fileGeneration;
  state.readingFiles = true;
  updateControls();
  const errors = [];
  try {
    for (const file of files) {
      if (generation !== state.fileGeneration) break;
      try {
        if (state.attachments.length >= 4) throw new Error('Attach up to four files per message.');
        const attachment = await readAttachment(pasted ? await preparePastedImage(file) : file, { validatedImage: pasted });
        if (generation !== state.fileGeneration) break;
        const prior = requestHistory().flatMap(message => message.attachments || []);
        if ([...prior, ...state.attachments, attachment].reduce((sum, item) => sum + attachmentSize(item), 0) > MAX_ATTACHMENT_TOTAL) throw new Error('This conversation has 2 MB of files. Start a new conversation to attach more.');
        state.attachments.push(attachment);
      } catch (error) { errors.push(`${file.name}: ${error.message}`); }
    }
  } finally {
    state.readingFiles = false;
    renderAttachments();
    updateControls();
    if (generation === state.fileGeneration) notify(errors.join(' '));
  }
}
$('attach-files').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', () => {
  const files = [...$('file-input').files];
  $('file-input').value = '';
  void attachFiles(files);
});
$('composer').addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = state.running ? 'none' : 'copy'; }
});
$('composer').addEventListener('drop', event => {
  event.preventDefault();
  void attachFiles([...event.dataTransfer.files]);
});

$('composer').addEventListener('submit', (event) => { event.preventDefault(); send(); });
$('prompt').addEventListener('input', () => {
  keepNewTabDraft();
  if (!$('prompt').value.trim()) {
    if (state.browserTask === '') state.browserTask = null;
    if (!state.retryMessage?.recallOSOnly) state.retryMessage = null;
  }
  resizePrompt();
});
$('prompt').addEventListener('paste', event => {
  const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
  if (!images.length) return;
  event.preventDefault();
  void attachFiles(images, { pasted: true });
});
$('prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!state.running) send();
  }
});
$('open-chat-tab').addEventListener('click', async () => {
  const url = chrome.runtime.getURL(FULL_CHAT_PATH);
  try {
    const tabs = await chrome.tabs.query({ windowId: state.windowId });
    const existing = tabs.find(tab => tab.url === url && !tab.incognito);
    if (existing) await chrome.tabs.update(existing.id, { active: true });
    else await chrome.tabs.create({ url, windowId: state.windowId });
    await chrome.sidePanel.close?.({ windowId: state.windowId });
  } catch (error) { notify(error.message); }
});
$('close-panel').addEventListener('click', async () => {
  if (state.running?.control) stop();
  try { await chrome.sidePanel.close({ windowId: state.windowId }); }
  catch (error) { notify(error.message); }
});
$('dismiss-notice').addEventListener('click', () => notify(''));
const autoSearchKey = 'breezer.chat.autoSearch';
$('auto-search').checked = localStorage.getItem(autoSearchKey) !== 'off';
$('auto-search').addEventListener('change', () => {
  localStorage.setItem(autoSearchKey, $('auto-search').checked ? 'on' : 'off');
});
addEventListener('storage', event => {
  if (event.key === autoSearchKey) $('auto-search').checked = event.newValue !== 'off';
});
$('browser-task-open').addEventListener('click', async () => {
  $('browser-theme-status').hidden = true;
  $('browser-theme-restore').hidden = true;
  $('browser-task-dialog').showModal();
  const theme = await readThemeState().catch(() => null);
  $('browser-theme-restore').hidden = !theme?.canRestore;
});
$('browser-task-close').addEventListener('click', () => $('browser-task-dialog').close());
$('browser-theme-restore').addEventListener('click', async () => {
  const button = $('browser-theme-restore');
  const status = $('browser-theme-status');
  button.disabled = true;
  try {
    const { restored } = await restorePreviousLook();
    button.hidden = true;
    status.textContent = restored ? 'Restored your previous look.' : 'There’s no previous look to restore.';
  } catch (error) {
    status.textContent = `Couldn’t restore the theme. ${error.message}`;
  } finally {
    button.disabled = false;
    status.hidden = false;
  }
});
$('browser-task-clear').addEventListener('click', () => {
  state.browserTask = '';
  updateControls();
  $('prompt').focus();
});
document.querySelectorAll('[data-browser-task]').forEach(button => button.addEventListener('click', () => {
  research.clear();
  setControl(false);
  notify('');
  state.browserTask = button.dataset.browserTask;
  $('browser-task-dialog').close();
  if (!$('prompt').value.trim()) $('prompt').value = BROWSER_TASKS[state.browserTask].prompt;
  resizePrompt();
  $('prompt').focus();
}));
$('context-toggle').addEventListener('click', () => {
  state.includeContext = !state.includeContext;
  if (!state.includeContext) setControl(false);
  if (state.includeContext) post({ type: 'context' });
  updateControls();
});
$('control-toggle').addEventListener('click', () => {
  $('control-toggle').dataset.tipDismissed = 'true';
  setControl(!state.control);
  notify(state.control ? 'Breezer can click, type, scroll, and navigate in this tab until you turn this off. It cannot use other tabs or apps. Press Stop or Escape to take over.' : '');
  updateControls();
});
const resetControlTip = () => {
  if (!$('control-toggle').matches(':hover, :focus-visible')) delete $('control-toggle').dataset.tipDismissed;
};
for (const type of ['pointerleave', 'blur']) $('control-toggle').addEventListener(type, resetControlTip);
$('control-toggle').addEventListener('keydown', event => {
  if (event.key === 'Escape') $('control-toggle').dataset.tipDismissed = 'true';
});
document.querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
  state.browserTask = null;
  $('prompt').value = button.dataset.prompt;
  if (button.dataset.control && state.page) {
    setControl(true);
    notify('Browser control is on for this tab. Describe the task, then send.');
  }
  resizePrompt();
  $('prompt').focus();
}));
$('new-chat').addEventListener('click', () => {
  stop();
  startOver();
  $('prompt').focus();
});
function startOver() {
  if (state.retryMessage?.recallOSOnly) $('prompt').value = '';
  research.clear();
  state.retryMessage = null;
  state.browserTask = null;
  state.fileGeneration++;
  state.attachments = [];
  state.recallOS = null;
  renderAttachments();
  state.messages = [];
  firstShownMessage = 0;
  messageNodes.clear();
  for (const card of themeCards) card.destroy();
  themeCards.clear();
  $('saved-messages').replaceChildren();
  $('live-messages').replaceChildren();
  $('load-older-messages').hidden = true;
  $('messages').classList.remove('is-paged');
  $('welcome').hidden = false;
  setControl(false);
  notify('');
  updateControls();
  if (state.chatId) setChatId(crypto.randomUUID());
  saveConversation();
  post({ type: 'clear-turn', ...(state.chatId ? { conversation: state.chatId, epoch: state.chatEpoch } : {}) });
  if (!fullChat) post({ type: 'context' });
}
// Chats were cleared in Settings or a New Tab. Nothing shown here may be saved again.
function clearedChats(epoch) {
  state.seenEpoch = epoch;
  if (state.chatEpoch === null || state.chatEpoch === epoch) return;
  stop();
  state.chatEpoch = epoch;
  startOver();
  notify('Chats were cleared.');
}
$('model-button').addEventListener('click', (event) => setModelMenu($('model-menu').hidden, event.detail === 0));
$('close-model-menu').addEventListener('click', dismissModelMenu);
$('copy-work-draft').addEventListener('click', async () => {
  const draft = $('prompt').value;
  if (!draft.trim()) return;
  try {
    await navigator.clipboard.writeText(draft);
    $('work-note').textContent = 'Text copied. Paste it in the workspace.';
  } catch {
    $('work-note').textContent = 'Couldn’t copy. Select and copy the draft manually.';
  }
});
// Arrows move between search and the model list; typing on a model searches.
$('model-menu').addEventListener('keydown', (event) => {
  const search = $('model-search');
  if (event.target.closest('#model-options') && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    search.focus();
    search.value += event.key;
    search.dispatchEvent(new Event('input'));
    return;
  }
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  const options = [search, ...$('model-options').querySelectorAll('.model-option:not(:disabled), .account-connect')].filter(node => node.checkVisibility());
  const index = options.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  options[(index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length].focus();
});
$('model-search').addEventListener('input', () => {
  state.modelQuery = $('model-search').value;
  renderModels();
});
$('model-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('model-options').querySelector('.model-option:not(:disabled)')?.click();
  } else if (event.key === 'Escape' && $('model-search').value) {
    // The first Escape clears a search; the next closes the picker.
    event.preventDefault();
    event.stopPropagation();
    $('model-search').value = '';
    state.modelQuery = '';
    renderModels();
  }
});
$('model-menu').addEventListener('focusout', (event) => {
  if (event.relatedTarget && !$('model-menu').contains(event.relatedTarget) && event.relatedTarget !== $('model-button')) setModelMenu(false);
});
function setDraftOpen(open) {
  document.querySelector('.panel').toggleAttribute('data-drafting', open);
  $('draft-toggle').textContent = open ? 'Hide draft' : 'Write a draft';
  $('draft-toggle').setAttribute('aria-expanded', String(open));
}
$('draft-toggle').addEventListener('click', () => {
  const open = !document.querySelector('.panel').hasAttribute('data-drafting');
  setDraftOpen(open);
  if (open) $('prompt').focus();
});
$('welcome-action').addEventListener('click', () => {
  if (state.providers.some((item) => item.available && item.authenticated)) setModelMenu(true, true);
  else if (!$('welcome-account-steps').open) {
    $('welcome-account-steps').open = true;
    $('welcome-account-steps').querySelector('summary').focus();
    renderWelcomeStatus(selectedModel());
  }
  else refreshModels();
});
$('welcome-account-steps').addEventListener('toggle', () => renderWelcomeStatus(selectedModel()));
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-copy-command]');
  if (!button) return;
  const command = button.parentElement.querySelector('code');
  try {
    await navigator.clipboard.writeText(command.textContent);
    button.textContent = 'Copied';
    const feedback = button.parentElement.querySelector('.copy-feedback');
    if (feedback) feedback.remove();
    $('announcer').textContent = 'Sign-in command copied.';
  } catch {
    selectText(command);
    button.textContent = 'Copy';
    let feedback = button.parentElement.querySelector('.copy-feedback');
    if (!feedback) {
      feedback = el('small', 'copy-feedback');
      feedback.setAttribute('role', 'status');
      button.parentElement.append(feedback);
    }
    feedback.textContent = 'Use your keyboard to copy.';
  }
});
$('close-account').addEventListener('click', () => $('account-dialog').close());
$('account-dialog').addEventListener('close', () => $('model-button').focus());
$('refresh-accounts').addEventListener('click', () => { $('account-dialog').close(); refreshModels(); });
$('inference-options').addEventListener('change', saveSettings);
$('refresh-models').addEventListener('click', refreshModels);
document.addEventListener('click', (event) => {
  if (!$('model-menu').contains(event.target) && !$('model-button').contains(event.target)) setModelMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    // A native dialog handles its own Escape; it must not also stop the reply.
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (!$('model-menu').hidden) dismissModelMenu();
    else if (state.running) stop();
  }
});
document.addEventListener('visibilitychange', () => {
  if (state.port) post({ type: 'visibility', visible: !document.hidden });
  if (document.hidden) {
    if (state.recallOS || state.recallOSRequest || state.recallOSPreview) {
      state.recallOS = null;
      clearRecallOSPreview();
      updateControls();
    }
    if (state.running?.control && !(fullChat && state.running.browserTask === 'agent')) stop();
    setControl(false);
    research.clear(undefined, !state.running?.submitted);
  }
  else if (state.port) {
    revealPanel();
    if (fullChat) sendNewTabDraft();
    else post({ type: 'context' });
  }
});
function openProfile() {
  $('profile-name').value = state.profile.name;
  $('profile-context').value = state.profile.context;
  $('profile-dialog').showModal();
}
$('open-profile').addEventListener('click', openProfile);

function reviewRecallOSRetry() {
  clearRecallOSPreview();
  openProfile();
  $('recallos-profile').open = true;
  $('recallos-status').textContent = 'Preview and attach the excerpt again to resend this message.';
  $('recallos-preview').focus();
}
$('close-profile').addEventListener('click', () => $('profile-dialog').close());
$('profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  state.profile = { name: $('profile-name').value.trim().slice(0, 80), context: $('profile-context').value.trim().slice(0, 6000) };
  try {
    await chrome.storage.local.set({ breezerProfile: state.profile });
    applyProfile();
    $('profile-dialog').close();
  } catch { notify('Your context could not be saved. Please try again.'); }
});

$('recallos-profile').hidden = PLATFORM !== 'mac' || chrome.extension?.inIncognitoContext === true;

function clearRecallOSPreview() {
  state.recallOSRequest = state.recallOSPreview = null;
  $('recallos-status').textContent = '';
  $('recallos-excerpt').value = '';
  $('recallos-excerpt').hidden = $('recallos-attach').hidden = true;
}

function acceptRecallOSPreview(message) {
  if (message.id !== state.recallOSRequest || !$('profile-dialog').open) return;
  state.recallOSRequest = null;
  updateControls();
  const preview = message.preview;
  const status = $('recallos-status');
  if (!message.ok) status.textContent = message.error;
  else if (!preview) status.textContent = 'RecallOS is disconnected. Set up a read-only client first.';
  else if (!preview.text) status.textContent = `There is no digest for ${preview.domain} at ${preview.origin}.`;
  else {
    state.recallOSPreview = preview;
    status.textContent = `${preview.domain} at ${preview.origin}.${preview.truncated ? ' Showing the first 6,000 characters.' : ''} Attach this excerpt to share it with the selected provider on Send.`;
    $('recallos-excerpt').value = preview.text;
    $('recallos-excerpt').hidden = $('recallos-attach').hidden = false;
  }
}

$('recallos-preview').addEventListener('click', event => {
  if (!event.isTrusted || document.hidden) return;
  keepNewTabDraft();
  clearRecallOSPreview();
  state.recallOSRequest = crypto.randomUUID();
  $('recallos-status').textContent = 'Reading your RecallOS profile…';
  updateControls();
  if (!post({ type: 'recallos-preview', id: state.recallOSRequest })) {
    state.recallOSRequest = null;
    $('recallos-status').textContent = 'Reopen the assistant to connect to Breezer’s native helper.';
    updateControls();
  }
});

$('recallos-attach').addEventListener('click', event => {
  if (!event.isTrusted || document.hidden || !state.recallOSPreview || state.running) return;
  state.recallOS = state.recallOSPreview;
  research.clear();
  state.browserTask = null;
  setControl(false);
  $('profile-dialog').close();
  updateControls();
  $('prompt').focus();
});

$('profile-dialog').addEventListener('close', () => {
  clearRecallOSPreview();
  updateControls();
});
$('recallos-draft').addEventListener('click', () => {
  state.recallOS = null;
  if (state.retryMessage?.recallOSOnly) {
    state.retryMessage = null;
    state.browserTask = null;
    state.fileGeneration++;
    state.attachments = [];
    $('prompt').value = '';
    renderAttachments();
  }
  resizePrompt();
  $('prompt').focus();
});

// Settings and other windows can update the choice while this panel is open.
localStorageChanges(chrome).addListener((changes) => {
  const profile = changes.breezerProfile?.newValue;
  if (profile && typeof profile.name === 'string' && typeof profile.context === 'string') { state.profile = profile; applyProfile(); }
  if (EXPERIMENTS_KEY in changes && !fullChat) state.keepChats = keepsSidebarChats(changes[EXPERIMENTS_KEY].newValue);
  const epoch = changes[CHAT_INDEX_KEY]?.newValue?.epoch;
  if (typeof epoch === 'string') clearedChats(epoch);
  if (MODEL_KEY in changes) {
    modelChangeObserved = true;
    const value = preferredModel(changes[MODEL_KEY].newValue);
    if (value?.model === state.preferredModel?.model && value?.provider === state.preferredModel?.provider) return;
    state.modelRefreshQueued = Boolean(value && !connectedModel(state.providers, value));
    applyModelSelection(value);
    refreshQueuedModel();
  }
});

function restoreNewTabDraft(tabId) {
  const key = handoffKey(tabId);
  try {
    const record = sessionStorage.getItem(key);
    const draft = JSON.parse(record);
    if (typeof draft?.prompt !== 'string' || !draft.prompt.trim() || draft.prompt.length > 24_000) return;
    const prompt = $('prompt');
    state.newTabDraft = { key, record, prompt: draft.prompt, createdAt: draft.createdAt, autoSend: !prompt.value };
    setDraftOpen(true);
    if (!prompt.value) {
      prompt.value = draft.prompt;
      resizePrompt();
    } else keepNewTabDraft();
  } catch { /* Chat can still open with an empty composer. */ }
}

function keepNewTabDraft() {
  const draft = state.newTabDraft;
  if (!draft) return;
  draft.autoSend = false;
  try {
    if (sessionStorage.getItem(draft.key) !== draft.record) return;
    const record = JSON.stringify({ prompt: $('prompt').value });
    sessionStorage.setItem(draft.key, record);
    draft.record = record;
  } catch { /* The draft is still in the composer. */ }
}

function consumeNewTabDraft(automatic) {
  const draft = state.newTabDraft;
  if (!draft) return !automatic;
  draft.autoSend = false;
  try {
    // Back can restore the draft in New Tab while this document is in history.
    const pending = sessionStorage.getItem(draft.key) === draft.record;
    if (pending) sessionStorage.removeItem(draft.key);
    state.newTabDraft = null;
    return pending || !automatic;
  } catch {
    notify('Your question is still here. Breezer couldn’t send it. Try again.');
    return false;
  }
}

function sendNewTabDraft() {
  const draft = state.newTabDraft;
  if (!draft?.autoSend || document.hidden || state.discoveryPending) return;
  draft.autoSend = false;
  const age = Date.now() - draft.createdAt;
  if (age >= 0 && age <= HANDOFF_TTL_MS && selectedModel() && !state.running
      && !state.attachments.length && !state.readingFiles && $('prompt').value === draft.prompt) void send(true);
  else keepNewTabDraft();
}

const keepsSidebarChats = value => {
  const { newTabComposer, newTabRecentChats } = normalizeExperiments(value);
  return newTabComposer && newTabRecentChats;
};

// Decide which chat this history entry shows before anything else runs. An entry
// with no identity is a new Ask, a saved chat opened from New Tab, or this tab's chat.
function openChatEntry(tabId) {
  const entry = globalThis.history?.state;
  if (validChatId(entry?.breezerChat)) {
    state.chatId = entry.breezerChat;
    state.openedChat = entry.opened === true;
    return 'entry';
  }
  let opened = null, asked = false;
  try {
    opened = sessionStorage.getItem(openChatKey(tabId));
    sessionStorage.removeItem(openChatKey(tabId));
    asked = sessionStorage.getItem(handoffKey(tabId)) !== null;
  } catch { /* A new chat still works. */ }
  if (validChatId(opened)) { setChatId(opened, true); return 'opened'; }
  setChatId(crypto.randomUUID());
  return asked ? 'asked' : 'tab';
}

// Two pages must never write one chat. A duplicated tab continues in its own copy.
async function chatOpenElsewhere(tabId) {
  const url = chrome.runtime.getURL?.(FULL_CHAT_PATH);
  const tabs = await chrome.tabs.query?.({}) ?? [];
  const keys = tabs.filter(tab => tab.id !== tabId && !tab.incognito && tab.url === url).map(tab => `${CHAT_ID_PREFIX}tab-${tab.id}`);
  if (!keys.length) return false;
  return Object.values(await chrome.storage.session.get(keys)).includes(state.chatId);
}

async function loadMessages(source, tabId) {
  const usable = messages => messages.filter((item) => ['user', 'assistant'].includes(item?.role) && typeof item.text === 'string').slice(-60);
  const session = (await chrome.storage.session.get(state.sessionKey))[state.sessionKey];
  const bound = (await chrome.storage.session.get(state.chatIdKey))[state.chatIdKey];
  const boundId = validChatId(bound) ? bound : null;
  if (!fullChat) {
    state.chatId = boundId ?? crypto.randomUUID();
    return Array.isArray(session) ? usable(session) : [];
  }
  if (source === 'asked') return [];
  if (source === 'tab' && boundId) setChatId(boundId);
  let messages = null;
  if (Array.isArray(session) && (source === 'tab' || boundId === state.chatId)) messages = usable(session);
  else {
    const saved = await loadChat(chrome, state.chatId);
    if (saved) messages = usable(saved.messages).map(message => {
      if (!message.themeProposal) return message;
      try { return { ...message, themeProposal: normalizeThemeProposal(message.themeProposal) }; }
      catch { const { themeProposal, ...rest } = message; return rest; }
    });
  }
  if (!messages && state.openedChat) notify('That chat is no longer saved on this device.');
  if (await chatOpenElsewhere(tabId).catch(() => false)) setChatId(crypto.randomUUID(), state.openedChat);
  return messages ?? [];
}

async function initialize() {
  try {
    const currentTab = fullChat ? await chrome.tabs.getCurrent() : null;
    let source = null;
    if (fullChat) {
      if (!Number.isInteger(currentTab?.id)) throw new Error('Open Breezer AI in a browser tab.');
      source = openChatEntry(currentTab.id);
      if (source === 'asked') restoreNewTabDraft(currentTab.id);
    }
    const [saved, currentWindow, experiments, epoch, memory] = await Promise.all([
      chrome.storage.local.get(['breezerProfile', MODEL_KEY, 'breezerModelPreferences']),
      fullChat ? null : chrome.windows.getCurrent(),
      fullChat ? null : readExperiments(chrome),
      readChatEpoch(chrome).catch(() => ''),
      chrome.storage.session.get(MODEL_CHOICE_KEY).catch(() => ({})),
    ]);
    if (saved.breezerProfile && typeof saved.breezerProfile.name === 'string' && typeof saved.breezerProfile.context === 'string') state.profile = saved.breezerProfile;
    if (!modelChangeObserved) state.preferredModel = preferredModel(saved[MODEL_KEY]);
    const choice = memory[MODEL_CHOICE_KEY];
    if (preferredModel(choice) && typeof choice.label === 'string') state.cachedChoice = choice;
    if (saved.breezerModelPreferences && typeof saved.breezerModelPreferences === 'object' && !Array.isArray(saved.breezerModelPreferences)) state.preferences = saved.breezerModelPreferences;
    state.windowId = fullChat ? currentTab.windowId : currentWindow.id;
    state.sessionKey = fullChat ? FULL_CHAT_PREFIX + currentTab.id : `breezer-conversation-${state.windowId}`;
    state.chatIdKey = CHAT_ID_PREFIX + (fullChat ? `tab-${currentTab.id}` : `window-${state.windowId}`);
    state.keepChats = fullChat ? currentTab.incognito !== true : currentWindow.incognito !== true && keepsSidebarChats(experiments);
    const messages = await loadMessages(source, currentTab?.id);
    // A clear that happened while this page was loading wins.
    const cleared = state.seenEpoch !== undefined && state.seenEpoch !== epoch;
    state.chatEpoch = state.seenEpoch ?? epoch;
    if (cleared && messages.length) setChatId(crypto.randomUUID());
    else {
      // Legacy replies carried no sharing marker. A compacted archive may have
      // dropped the question that identified a reply as coming from RecallOS.
      const questions = new Map(messages.filter(message => message.role === 'user').map(message => [message.id, message]));
      for (const question of questions.values()) {
        if (/^RecallOS profile \([a-z0-9_-]+\)$/.test(question.contextTitle)) question.recallOSOnly = true;
      }
      for (const message of messages) {
        if (message.role !== 'assistant' || typeof message.id !== 'string' || !message.id.endsWith('-reply')) continue;
        const question = questions.get(message.id.slice(0, -6));
        if (!question || question.recallOSOnly) message.recallOSOnly = true;
      }
      state.messages = messages;
      if (messages.length) prependSavedMessages(messages.length);
      // Keep a short recent batch at the bottom so older messages can fill the space above it.
      $('messages').classList.toggle('is-paged', firstShownMessage > 0);
    }
    if (state.messages.some(message => message.localOnly)) setDraftOpen(true);
    if (fullChat) {
      // A draft belongs to a chat that has not started, never to an older one.
      if (source !== 'asked' && !state.openedChat && !state.messages.length) restoreNewTabDraft(currentTab.id);
      // Other tabs need to know which chat this tab shows before its next message.
      void chrome.storage.session.set({ [state.sessionKey]: state.messages, [state.chatIdKey]: state.chatId }).catch(() => {});
    }
    applyProfile();
    state.port = chrome.runtime.connect({ name: 'breezer-panel' });
    state.port.onMessage.addListener(receive);
    state.port.onDisconnect.addListener(() => {
      state.port = null;
      state.recallOS = null;
      clearRecallOSPreview();
      notify('The assistant disconnected. Reopen it with ⌘ K to reconnect.');
      finish();
    });
    post({ type: 'init', windowId: state.windowId, conversation: state.chatId, epoch: state.chatEpoch });
    post({ type: 'visibility', visible: !document.hidden });
    if (!fullChat) post({ type: 'context' });
    updateControls();
    scrollToBottom();
    revealPanel();
    $('prompt').focus({ preventScroll: true });
  } catch (error) {
    notify(`Could not open the assistant: ${error.message}`);
  }
}

if (fullChat) document.documentElement.dataset.fullChat = 'true';
// A history-cached chat can hold a stale port and draft while New Tab is open.
if (fullChat) addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void startPanelTheme();
const stopPersonalityLook = startPersonalityLook();
addEventListener('pagehide', stopPersonalityLook, { once: true });
initialize();
