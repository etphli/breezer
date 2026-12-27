import { el, setRadioValue, wireRadioGroup } from './settings-controls.js';
import { CHAT_INDEX_KEY, PERSONALITIES, applyGlassMaterial, applyPersonalityLook, glassSupport, readExperiments, watchExperiments, wireClearChats, writeExperiments } from './experiments.js';
import { HAS_NATIVE_HELPER } from './platform.js';

const LOOK_MESSAGES = {
  applied: () => 'Browser colors changed to match. Choose Standard to put yours back.',
  restored: () => 'Your previous browser colors are back.',
  kept: (reason) => `Browser colors stayed the same. ${reason || ''}`.trim(),
  unavailable: () => 'This build can’t change browser colors, so only Breezer pages change.',
  unchanged: () => '',
};

// Former experiments now live in their usual categories. Each group names the
// container in preferences.html that receives it; the Experiments page keeps only
// features that are still taking shape.
const GROUPS = [
  {
    target: 'appearance-glass-settings', id: 'glass', title: 'Glass',
    terms: 'glass translucent blur transparency vibrancy window material opacity',
    rows: [
      { flag: 'glass', label: 'Glossy glass', terms: 'glass translucent blur transparency vibrancy window material',
        description: (support) => (support.native
          ? 'Translucent window and New Tab surfaces. Fullscreen and Reduce transparency stay solid.'
          : 'Translucent New Tab surfaces. This build keeps the window frame solid, as do fullscreen and Reduce transparency.') },
    ],
  },
  {
    target: 'layout-sidebar-settings', id: 'sidebar-tools', title: 'Sidebar tools',
    terms: 'sidebar address search spaces dock tab containers logins',
    rows: [
      { flag: 'sidebarSearch', label: 'Address search in the sidebar', terms: 'address bar url search omnibox sidebar location',
        description: () => 'Moves the address and the toolbar’s buttons into the sidebar.' },
      { flag: 'spaceDock', label: 'Space dock', terms: 'spaces dock switcher bottom sidebar icons',
        description: () => 'Shows your spaces as a row of icons at the foot of the sidebar.' },
      { flag: 'tabContainers', label: 'Tab containers', terms: 'containers accounts logins cookies separate multiple identity',
        description: () => 'Adds a button above your spaces that opens tabs with separate logins for the same site.' },
    ],
  },
  {
    target: 'newtab-layout-settings', id: 'newtab-layout', title: 'New Tab',
    terms: 'new tab page layout composer',
    rows: [
      { flag: 'newTabComposer', label: 'Search and ask box', terms: 'new tab composer search ask ai minimal',
        description: () => 'Adds Ask Breezer to search and uses a compact New Tab layout.' },
      { flag: 'newTabRecentChats', label: 'Recent conversations', parent: 'newTabComposer', terms: 'chats conversations history assistant recent',
        description: () => 'Lists your chats under the box. They stay on this device for seven days after the last message.' },
      { flag: 'newTabShortcuts', label: 'Site shortcuts', parent: 'newTabComposer', terms: 'shortcuts sites favorites icons frequent',
        description: () => 'Shows your frequent sites as small icons under the box.' },
    ],
  },
  {
    target: null, id: 'experiments', title: 'Experiments',
    terms: 'experiments labs beta preview features',
    note: 'Features still taking shape. Each one starts off, and turning it off brings back the usual Breezer.',
    rows: [
      { flag: 'newTabClock', label: 'New Tab clock', terms: 'clock time date new tab',
        description: () => 'Shows the time and date on New Tab, following your system’s 12- or 24-hour setting.' },
    ],
  },
];

function clearChatsRow(api) {
  const row = el('div', 'setting-row', { 'data-search-terms': 'clear delete saved chats conversations history', 'data-experiment-row': 'savedChats' });
  const text = el('span', 'setting-label');
  const name = el('span', '', { text: 'Saved chats' });
  const help = el('small', '', { role: 'status', text: 'Clears saved chats and any that are open.' });
  text.append(name, help);
  const button = el('button', 'button', { type: 'button', id: 'clear-saved-chats', text: 'Clear' });
  wireClearChats(button, api, {
    onCleared: () => { help.textContent = 'Chats cleared.'; },
    onError: () => { help.textContent = 'Couldn’t clear your chats. Try again.'; },
  });
  row.append(text, button);
  return row;
}

export async function mountExperimentSettings({ container, api, appearanceReady, assistant = HAS_NATIVE_HELPER }) {
  const supportReady = appearanceReady ? appearanceReady.then(({ nativeGlass }) => ({ native: nativeGlass })) : glassSupport(api);
  const [support, initial] = await Promise.all([supportReady, readExperiments(api)]);
  let value = initial;
  const doc = container.ownerDocument;
  // Groups go to their category's container, or here when a page lacks it.
  const placed = new Map();
  const place = (target, node) => {
    const host = (target && doc.getElementById(target)) || container;
    if (!placed.has(host)) placed.set(host, []);
    placed.get(host).push(node);
  };
  const inputs = new Map();
  const errors = new Map();
  const sectionFor = ({ id, title, terms, note, experiments }) => {
    const section = el('section', `settings-section${experiments ? ' experiments' : ''}`, { 'aria-labelledby': `${id}-heading`, 'data-search-terms': terms });
    section.append(el('h2', experiments ? 'sr-only' : '', { id: `${id}-heading`, text: title }));
    if (note) section.append(el('p', 'section-note', { text: note }));
    const error = el('p', 'field-error', { id: `${id}-error`, role: 'alert' });
    error.hidden = true;
    return { section, error };
  };
  const opacityRow = el('div', 'setting-row experiment-child', { 'data-search-terms': 'glass opacity transparency translucent', 'data-experiment-row': 'glassOpacity' });
  const opacityLabel = el('label', 'setting-label', { for: 'experiment-glass-opacity', text: 'Glass opacity' });
  const opacityHelp = el('small', '', { id: 'glass-opacity-help', text: 'Adjusts glossy surfaces on New Tab and the sidebar.' });
  opacityLabel.append(opacityHelp);
  const opacityControls = el('span', 'range-control');
  const opacity = el('input', '', { id: 'experiment-glass-opacity', type: 'range', min: '0', max: '100', 'aria-describedby': opacityHelp.id });
  const opacityValue = el('output', '', { for: opacity.id });
  opacityControls.append(opacity, opacityValue);
  opacityRow.append(opacityLabel, opacityControls);

  for (const group of GROUPS) {
    const { section, error } = sectionFor({ ...group, experiments: group.id === 'experiments' });
    if (group.id === 'experiments') section.id = 'experiments-section';
    const list = el('div', 'setting-group experiment-group');
    for (const row of group.rows) {
      if (!assistant && row.flag === 'newTabRecentChats') continue;
      if (row.flag === 'tabContainers' && !api.breezerPrivate?.openTabContainer) continue;
      const searchOnly = !assistant && row.flag === 'newTabComposer';
      const id = `experiment-${row.flag}`;
      const node = el('div', `setting-row${row.parent ? ' experiment-child' : ''}`, { 'data-search-terms': searchOnly ? 'new tab search box' : row.terms, 'data-experiment-row': row.flag });
      const text = el('label', 'setting-label', { for: id });
      const small = el('small', '', { text: searchOnly ? 'Use a compact New Tab layout with web search.' : row.description(support) });
      const name = el('span', '', { text: searchOnly ? 'Search box' : row.label });
      text.append(name, small);
      const input = el('input', 'toggle', { id, type: 'checkbox' });
      input.dataset.experiment = row.flag;
      if (row.parent) input.dataset.parent = row.parent;
      inputs.set(row.flag, input);
      errors.set(input, error);
      node.append(text, input);
      list.append(node);
      if (row.flag === 'glass') { list.append(opacityRow); errors.set(opacity, error); }
    }
    section.append(list, error);
    place(group.target, section);
  }

  // Assistant: reply style and saved chats.
  const { section: assistantSection, error: assistantError } = sectionFor({ id: 'assistant-style', title: 'Personality', terms: 'personality reply style tone voice theme look colors concise brief warm tutor direct assistant command k saved chats' });
  const personalityGroup = el('div', 'setting-group experiment-group');
  const personalityRow = el('div', 'setting-row experiment-personality', { 'data-search-terms': 'personality reply style tone voice theme look colors concise brief warm tutor direct assistant command k' });
  const personalityLabel = el('span', 'setting-label', { id: 'experiment-personality-label' });
  const personalityHelp = el('small', '', { id: 'experiment-personality-help' });
  const personalityName = el('span', '', { text: 'Style' });
  personalityLabel.append(personalityName, personalityHelp);
  const choices = el('div', 'segmented experiment-segmented', { role: 'radiogroup', 'aria-labelledby': 'experiment-personality-label', 'aria-describedby': 'experiment-personality-help' });
  for (const [id, preset] of Object.entries(PERSONALITIES)) {
    const choice = el('button', '', { type: 'button', role: 'radio', 'aria-checked': 'false' });
    choice.dataset.value = id;
    choice.textContent = preset.label;
    choices.append(choice);
  }
  personalityRow.append(personalityLabel, choices);
  const personalityNote = el('p', 'experiment-note', { text: 'Applies to the sidebar and New Tab. Choose Standard to return to your previous look.' });
  const lookStatus = el('p', 'experiment-note experiment-look-status', { role: 'status', 'aria-live': 'polite' });
  lookStatus.hidden = true;
  personalityGroup.append(personalityRow, personalityNote, lookStatus, clearChatsRow(api));
  assistantSection.append(personalityGroup, assistantError);
  if (assistant) place('assistant-style-settings', assistantSection);
  else if (HAS_NATIVE_HELPER && !api.extension?.inIncognitoContext) {
    const saved = await api.storage.local.get(CHAT_INDEX_KEY).catch(() => ({}));
    if (saved[CHAT_INDEX_KEY]?.chats?.length) doc.getElementById('assistant-install')?.append(clearChatsRow(api));
  }

  for (const [host, nodes] of placed) host.replaceChildren(...nodes);
  if (!placed.has(container)) container.replaceChildren();

  const render = () => {
    opacity.value = value.glassOpacity;
    opacityValue.textContent = `${value.glassOpacity}%`;
    opacity.disabled = !value.glass || opacity.dataset.saving === 'true';
    opacityRow.classList.toggle('muted-row', !value.glass);
    for (const [flag, input] of inputs) {
      input.checked = value[flag];
      const parent = input.dataset.parent;
      const muted = parent && !value[parent];
      input.disabled = Boolean(muted) || input.dataset.saving === 'true';
      input.closest('.setting-row').classList.toggle('muted-row', Boolean(muted));
    }
    const shown = wantedPersonality ?? value.personality;
    setRadioValue(choices, shown);
    personalityHelp.textContent = PERSONALITIES[shown].description;
  };

  // Saves run one at a time, so a slow look or storage write cannot finish after
  // a later choice and leave the older one stored.
  let queue = Promise.resolve();
  const enqueue = (task) => (queue = queue.then(task, task));
  // The personality the person chose last but which is not saved yet.
  let wantedPersonality = null;
  let personalityQueued = false;

  const saveNow = async (patch, input) => {
    const error = errors.get(input) ?? assistantError;
    error.hidden = true;
    if (input) input.dataset.saving = 'true';
    try {
      // The native material changes first; the experiment is stored only after it succeeds.
      const material = 'glass' in patch ? () => applyGlassMaterial(api, patch.glass) : null;
      let look = null;
      if ('personality' in patch) look = await applyPersonalityLook(api, patch.personality);
      value = await writeExperiments(api, patch, material);
      if (look) {
        lookStatus.textContent = LOOK_MESSAGES[look.colors](look.reason);
        lookStatus.hidden = !lookStatus.textContent;
      }
    } catch (failure) {
      error.textContent = `Couldn’t save that setting. ${failure?.message || 'Try again.'}`;
      error.hidden = false;
    } finally {
      if (input) delete input.dataset.saving;
      render();
      input?.focus();
    }
  };

  const save = (patch, input) => enqueue(() => saveNow(patch, input));

  for (const [flag, input] of inputs) input.addEventListener('change', () => void save({ [flag]: input.checked }, input));
  opacity.addEventListener('input', () => { opacityValue.textContent = `${opacity.value}%`; });
  opacity.addEventListener('change', () => void save({ glassOpacity: opacity.valueAsNumber }, opacity));
  // Quick choices coalesce: a queued save applies whichever preset is wanted when it runs.
  const choose = (id) => {
    if (id === (wantedPersonality ?? value.personality)) return;
    wantedPersonality = id;
    render();
    if (personalityQueued) return;
    personalityQueued = true;
    void enqueue(async () => {
      while (wantedPersonality !== null) {
        const next = wantedPersonality;
        if (next !== value.personality) await saveNow({ personality: next });
        if (wantedPersonality === next) wantedPersonality = null;
      }
      personalityQueued = false;
      render();
    });
  };
  wireRadioGroup(choices, choose);
  const stop = watchExperiments(api, (next) => { value = next; render(); });
  render();
  return { dispose: stop };
}
