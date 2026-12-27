// Shared by the sidebar and New Tab. The native omnibox owns matching and navigation.
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const MAX_SUGGESTIONS = 8;
// The browser refuses omnibox text over 8192 UTF-8 bytes (kMaxInputBytes in
// omnibox_api.cc), so the length is measured the same way.
const MAX_ADDRESS_BYTES = 8192;
export const fitsAddressText = (text) => new TextEncoder().encode(text).length <= MAX_ADDRESS_BYTES;

const oneLine = (value) => value.replace(/[\r\n]+/g, ' ');

const svg = (root, tag, attrs, children = []) => {
  const node = root.createElementNS(SVG_NAMESPACE, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};
const searchGlyph = (root) => svg(root, 'svg', { viewBox: '0 0 16 16' }, [svg(root, 'circle', { cx: 7, cy: 7, r: 4.25 }), svg(root, 'path', { d: 'm10.2 10.2 3.3 3.3' })]);

export function installAddressSuggestions({ api, root, input, list, favicon = () => null, isActive, commands, onOpen, onCount = () => {} }) {
  const bridge = api?.breezerPrivate;
  const available = typeof bridge?.queryOmnibox === 'function' && typeof bridge.openOmnibox === 'function';
  let typed = '', matches = [], revision = null, answered = null;
  let active = 0, moved = false, preventInline = false, token = 0, querying = false;
  // Keep command rows with the active query so stopping it releases them
  // immediately, even while a native provider is still answering.
  let mergeCommands;

  const caretAtEnd = () => input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
  const setText = (value, start = value.length, end = start) => { input.value = value; input.setSelectionRange(start, end); };
  // What the box shows while it is still the text the person typed.
  const completion = () => (!moved && !preventInline && matches[0]?.isDefault ? matches[0].inlineAutocompletion || '' : '');
  const showing = (ending) => ending && input.value === typed + ending && input.selectionStart === typed.length;

  const hide = () => {
    list.hidden = true;
    list.replaceChildren();
    input.removeAttribute('aria-activedescendant');
    onCount(null);
  };

  // Forgets the query. The browser stops its providers when one was running.
  const close = ({ restore = false } = {}) => {
    token += 1;
    commands?.cancel();
    // A row or ending that was only offered is not part of the draft.
    if (restore && (moved || showing(completion()))) setText(typed);
    const stop = querying;
    querying = false;
    mergeCommands = undefined;
    matches = []; revision = null; answered = null; active = 0; moved = false;
    hide();
    if (stop) void Promise.resolve(bridge.queryOmnibox({ text: '', preventInline: true })).catch(() => {});
  };

  const mark = () => {
    [...list.children].forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
    const row = list.children[active];
    if ((moved || commands?.enabled) && row) {
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };

  const make = (tag, className, content) => {
    const node = root.createElement(tag);
    node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const render = () => {
    if (!matches.length) { hide(); return; }
    list.replaceChildren(...matches.map((match, index) => {
      const url = match.kind === 'url';
      const row = make('li', 'suggestion');
      row.id = `${list.id}-${index}`;
      row.dataset.kind = match.kind;
      row.setAttribute('role', 'option');
      const icon = make('span', 'suggestion-icon');
      icon.setAttribute('aria-hidden', 'true');
      const src = url ? favicon(match.url) : null;
      if (src) {
        const img = root.createElement('img');
        img.alt = ''; img.width = img.height = 16;
        img.addEventListener('error', () => img.remove());
        img.src = src;
        icon.append(img);
      } else if (match.symbol) icon.textContent = match.symbol;
      else if (match.kind === 'search') icon.append(searchGlyph(root));
      row.append(icon,
        make('span', 'suggestion-title', (url && match.description) || match.contents || match.fillIntoEdit),
        make('span', 'suggestion-detail', url ? (match.description ? match.contents : '') : match.description));
      // Keeps the caret in the box; the click still chooses the row.
      row.addEventListener('mousedown', (event) => event.preventDefault());
      row.addEventListener('click', () => { active = index; moved = true; onOpen(); });
      return row;
    }));
    list.hidden = false;
    mark();
    onCount(matches.length);
  };

  // Shows the default match's ending, selected, so typing on replaces it.
  const complete = (wasEnding) => {
    if (root.activeElement !== input || moved) return;
    const shown = showing(wasEnding);
    if (!(input.value === typed && caretAtEnd()) && !shown) return;
    const ending = completion();
    if (ending !== (shown ? wasEnding : '')) setText(typed + ending, typed.length, typed.length + ending.length);
  };

  const accept = (result) => {
    const wasEnding = completion();
    const chosen = moved ? matches[active] : null;
    matches = (Array.isArray(result?.matches) ? result.matches : []).slice(0, result?.limit ?? MAX_SUGGESTIONS);
    revision = result?.revision;
    answered = typed;
    const index = chosen ? matches.findIndex((match) => chosen.id ? match.id === chosen.id : match.url === chosen.url && match.fillIntoEdit === chosen.fillIntoEdit) : 0;
    active = Math.max(index, 0);
    // The chosen row is gone. Go back to the typed text, never to another row.
    if (index < 0) { moved = false; setText(typed); }
    complete(wasEnding);
    render();
  };

  const query = () => {
    const mine = ++token;
    mergeCommands = undefined;
    const source = commands?.enabled ? commands.results(typed, preventInline) : null;
    if (source) {
      preventInline ||= source.preventInline === true;
      accept(source.merge([]));
      if (source.extra) void source.extra.then(rows => {
        if (mine === token) accept(source.merge(rows));
      });
      if (!source.native || !available) {
        if (querying) void Promise.resolve(bridge.queryOmnibox({ text: '', preventInline: true })).catch(() => {});
        querying = false;
        return;
      }
    }
    mergeCommands = source?.merge;
    querying = true;
    void queryNative(mine);
  };

  const queryNative = async (mine) => {
    try {
      let result = await bridge.queryOmnibox({ text: oneLine(typed), preventInline });
      while (mine === token) {
        accept(mergeCommands ? { ...mergeCommands(result.matches || []), revision: result.revision } : result);
        if (result.done || typeof bridge.nextOmniboxResult !== 'function') { querying = false; return; }
        result = await bridge.nextOmniboxResult(result.revision);
      }
    } catch {
      if (mine === token) { querying = false; if (!mergeCommands) close(); }
    } finally {
      if (mine === token) mergeCommands = undefined;
    }
  };

  const update = (event) => {
    if (!available && !commands?.enabled) return;
    if (root.hidden && commands?.enabled) return;
    if (!isActive() || (!input.value.trim() && !commands?.enabled) || !fitsAddressText(oneLine(input.value))) { close(); return; }
    commands?.cancel();
    typed = input.value;
    moved = false;
    matches = []; answered = null;
    if (!list.hidden) hide();
    // Deleting, pasting or editing in the middle must not add text back.
    const kind = event?.inputType ?? '';
    preventInline = !(kind.startsWith('insert') && kind !== 'insertFromPaste' && kind !== 'insertFromDrop' && caretAtEnd()) || /[\r\n]/.test(typed);
    query();
  };

  input.addEventListener('input', (event) => { if (!event.isComposing) update(event); });
  input.addEventListener('compositionend', () => update());

  return {
    available,
    close,
    update,
    explicitlySelected: () => moved,
    selected: () => !list.hidden && answered === typed ? matches[active] : null,
    // True when the key belonged to the suggestions.
    key(key) {
      if (list.hidden || !matches.length) return false;
      if (key === 'Escape') { close({ restore: true }); return true; }
      const step = { ArrowDown: 1, ArrowUp: -1 }[key];
      if (!step) return false;
      active = (active + step + matches.length) % matches.length;
      moved = true;
      setText(matches[active].fillIntoEdit);
      mark();
      return true;
    },
    // Opens the chosen row, or what the browser decides the text means. Rejects
    // when the browser could not open it, so the caller can still act on Enter.
    async open({ tabId, tabIndex } = {}) {
      const request = { text: oneLine(input.value.trim()) };
      if (tabId !== undefined) request.tabId = tabId;
      if (tabIndex !== undefined) request.tabIndex = tabIndex;
      const fresh = answered !== null && answered === typed && matches.length > 0;
      const unchanged = fresh && matches[0].isDefault && input.value === typed + completion()
        && completion() === (matches[0].inlineAutocompletion || '');
      if (fresh && (moved || unchanged)) Object.assign(request, { revision, index: matches[active].nativeIndex ?? active });
      token += 1;
      querying = false;
      mergeCommands = undefined;
      matches = []; answered = null; moved = false;
      hide();
      await bridge.openOmnibox(request);
    },
  };
}
