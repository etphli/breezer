import { parseBinaryPlist } from './browser-import-plist.js';
import { addEntry, addFolder } from './workspace-store.js';

const invalid = 'Choose a bookmarks HTML export, a Chromium Bookmarks file (Bookmarks or .json), a Firefox or Zen bookmark backup (.json or .jsonlz4), or a Safari XML or binary plist.';
const tooLarge = 'Choose a smaller export with up to 2,000 links and 24 folder levels.';
const label = (value, max) => value.replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\ud800-\udbff]$/, '').trim();

function readHTML(text, add) {
  // Template contents stay inert, including remote icons and embedded frames.
  const template = document.createElement('template');
  template.innerHTML = text;
  if (!template.content.querySelector('dl dt a[href]')) throw new Error(invalid);
  const paths = new Map();
  const headings = new Map();
  for (const item of template.content.querySelectorAll('dl, h3, dt a')) {
    const parent = item.parentElement?.closest('dl');
    const { path = [], depth = 0 } = paths.get(parent) ?? {};
    if (item.localName === 'h3') {
      headings.set(parent, label(item.textContent, 80));
    } else if (item.localName === 'dl') {
      const name = headings.get(parent);
      headings.delete(parent);
      if (depth > 24) throw new Error(tooLarge);
      paths.set(item, { path: name ? [...path, name] : path, depth: depth + 1 });
    } else if (parent) {
      headings.delete(parent);
      add(path, item.textContent, item.getAttribute('href'));
    }
  }
}

function safariXMLRoot(text) {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(text)) throw new Error(invalid);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'plist' || root.childElementCount !== 1 || doc.querySelector('parsererror')) throw new Error(invalid);

  return root.firstElementChild;
}

function readSafari(input, add) {
  const binary = typeof input !== 'string';
  const root = binary ? parseBinaryPlist(input) : safariXMLRoot(input);
  function dictionary(node) {
    if (node instanceof Map) return node;
    if (node?.localName !== 'dict') throw new Error(invalid);
    const fields = new Map();
    for (let key = node.firstElementChild; key; key = key.nextElementSibling.nextElementSibling) {
      if (key.localName !== 'key' || !key.nextElementSibling || fields.has(key.textContent)) throw new Error(invalid);
      fields.set(key.textContent, key.nextElementSibling);
    }
    return fields;
  }

  function string(node) {
    if (node === undefined) return '';
    if (typeof node === 'string') return node;
    if (node?.localName === 'string' && !node.childElementCount) return node.textContent;
    throw new Error(invalid);
  }
  function visit(node, path, depth = 0) {
    const fields = dictionary(node);
    const title = string(fields.get('Title'));
    const children = fields.get('Children');
    if (fields.has('Children')) {
      if (fields.has('URLString')) throw new Error(invalid);
      if (binary ? !Array.isArray(children) : children.localName !== 'array') throw new Error(invalid);
      const items = binary ? children : children.children;
      const name = title === 'com.apple.ReadingList' ? 'Reading List' : label(title, 80);
      if (name) path = [...path, name];
      if (depth > 24 || path.length > 24) throw new Error(tooLarge);
      for (const child of items) visit(child, path, depth + 1);
    } else if (fields.has('URLString')) {
      const info = fields.get('URIDictionary');
      add(path, (info !== undefined && string(dictionary(info).get('title'))) || title, string(fields.get('URLString')));
    }
  }
  visit(root, []);
}

function readChromium(roots, add) {
  if (!roots || typeof roots !== 'object' || Array.isArray(roots)) throw new Error(invalid);

  function visit(node, path, depth) {
    if (typeof node?.name !== 'string') throw new Error(invalid);
    if (node.type === 'url') {
      if (!depth || typeof node.url !== 'string' || 'children' in node) throw new Error(invalid);
      add(path, node.name, node.url);
      return;
    }
    if (node.type !== 'folder' || !Array.isArray(node.children)) throw new Error(invalid);
    if (depth >= 24) throw new Error(tooLarge);
    const name = label(node.name, 80);
    if (name) path = [...path, name];
    for (const child of node.children) visit(child, path, depth + 1);
  }

  // Preserve file order and ignore non-bookmark metadata alongside the roots.
  const standard = ['bookmark_bar', 'other', 'synced'];
  if (!standard.some(key => Object.hasOwn(roots, key))) throw new Error(invalid);
  for (const [key, root] of Object.entries(roots)) {
    if (standard.includes(key) || root?.type === 'folder') visit(root, [], 0);
  }
}


// Firefox and Zen write the same Places backup: nested containers with
// `children`, ordered by each child's `index`, under fixed root folders.
const placesRoots = {
  menu________: 'Bookmarks Menu', toolbar_____: 'Bookmarks Toolbar',
  unfiled_____: 'Other Bookmarks', mobile______: 'Mobile Bookmarks',
};
const container = 'text/x-moz-place-container';

function readFirefox(root, add) {
  function ordered(children) {
    if (!Array.isArray(children)) throw new Error(invalid);
    for (const child of children) {
      if (!child || typeof child !== 'object' || Array.isArray(child)) throw new Error(invalid);
      if ('index' in child && !Number.isSafeInteger(child.index)) throw new Error(invalid);
      if (child.title != null && typeof child.title !== 'string') throw new Error(invalid);
    }
    // Backups list children in index order already; sort only when every child says otherwise.
    if (!children.every(child => 'index' in child)) return children;
    return children.map((child, at) => [child, at]).sort((a, b) => a[0].index - b[0].index || a[1] - b[1]).map(([child]) => child);
  }
  function visit(node, path, depth) {
    if (node.type === 'text/x-moz-place') {
      if (typeof node.uri !== 'string' || 'children' in node) throw new Error(invalid);
      add(path, node.title ?? '', node.uri);
    } else if (node.type === container) {
      if (!('children' in node)) return;
      if (depth >= 24) throw new Error(tooLarge);
      // Tag folders repeat bookmarks already filed elsewhere.
      if (node.root === 'tagsFolder' || node.guid === 'tags________') return;
      const name = depth ? label(placesRoots[node.guid] ?? node.title ?? '', 80) : '';
      const next = name ? [...path, name] : path;
      for (const child of ordered(node.children)) visit(child, next, depth + 1);
    } else if (node.type !== 'text/x-moz-place-separator') {
      throw new Error(invalid);
    }
  }
  visit(root, [], 0);
}

function readJSON(text, add) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(invalid);
  }
  if (data?.type === container && Array.isArray(data.children)) readFirefox(data, add);
  else readChromium(data?.roots, add);
}

// Firefox stores automatic backups as mozLz40: magic, little-endian size, raw LZ4 block.
const mozLz4Magic = 'mozLz40\0';
function decodeMozLz4(buffer) {
  const input = new Uint8Array(buffer);
  if (input.length < 12 || String.fromCharCode(...input.subarray(0, 8)) !== mozLz4Magic) throw new Error(invalid);
  const size = new DataView(buffer).getUint32(8, true);
  if (size > 32 * 1024 * 1024) throw new Error('Choose a backup that expands to less than 32 MiB.');
  const output = new Uint8Array(size);
  let at = 12;
  let out = 0;
  const length = () => {
    let total = 0;
    let byte;
    do {
      if (at >= input.length) throw new Error(invalid);
      byte = input[at++];
      total += byte;
    } while (byte === 255);
    return total;
  };
  while (at < input.length) {
    const token = input[at++];
    let literals = token >> 4;
    if (literals === 15) literals += length();
    if (at + literals > input.length || out + literals > size) throw new Error(invalid);
    output.set(input.subarray(at, at + literals), out);
    at += literals;
    out += literals;
    if (at === input.length) break;
    if (at + 2 > input.length) throw new Error(invalid);
    const offset = input[at] | input[at + 1] << 8;
    at += 2;
    let match = token & 15;
    if (match === 15) match += length();
    match += 4;
    if (!offset || offset > out || out + match > size) throw new Error(invalid);
    for (let end = out + match; out < end; out++) output[out] = output[out - offset];
  }
  if (out !== size) throw new Error(invalid);
  return output.buffer;
}

export async function parseExport(file) {
  let read;
  if (/\.(xml|plist)$/i.test(file.name)) read = readSafari;
  else if (/\.html?$/i.test(file.name)) read = readHTML;
  else if (/^Bookmarks$|\.json(lz4)?$/i.test(file.name)) read = readJSON;
  else throw new Error(invalid);
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose an export smaller than 8 MiB.');
  let buffer = await file.arrayBuffer();
  if (/\.jsonlz4$/i.test(file.name)) buffer = decodeMozLz4(buffer);
  const binary = /\.plist$/i.test(file.name) &&
    String.fromCharCode(...new Uint8Array(buffer).subarray(0, 6)) === 'bplist';
  let input = buffer;
  if (!binary) {
    try {
      input = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new Error(invalid);
    }
    if (input.includes('\0')) throw new Error(invalid);
  }
  const rows = [];
  let skipped = 0;
  function add(path, title, value) {
    if (rows.length + skipped >= 2000) throw new Error(tooLarge);
    const url = value && /^https?:\/\//i.test(value) && !/[\x00-\x20\\]/.test(value) && URL.parse(value);
    if (!url || url.username || url.password || url.href.length > 8192) {
      skipped++;
      return;
    }
    rows.push({
      folder: label(path.join(' › '), 80) || 'Bookmarks',
      url: url.href,
      title: label(title, 200) || url.hostname,
    });
  }
  read(input, add);
  if (!rows.length) throw new Error('No usable web links found. Check the export and choose another file.');
  return { rows, skipped };
}

// A link may intentionally appear in both Reading List and another folder.
// Keep contiguous runs separate so a parent can resume after a nested folder.
export function planImport(space, { rows, skipped }) {
  const seen = new Map();
  function include(folder, url) {
    if (!seen.has(folder)) seen.set(folder, new Set());
    const urls = seen.get(folder);
    if (urls.has(url)) return false;
    urls.add(url);
    return true;
  }
  for (const node of space.pinned) {
    if (node.kind !== 'folder' || node.section === 'today') continue;
    for (const entry of node.children) include(node.name, URL.parse(entry.url)?.href);
  }
  const folders = [];
  let count = 0;
  for (const row of rows) {
    if (!include(row.folder, row.url)) continue;
    if (folders.at(-1)?.name !== row.folder) folders.push({ name: row.folder, entries: [] });
    folders.at(-1).entries.push(row);
    count++;
  }
  return { folders, count, duplicates: rows.length - count, skipped };
}

export function saveImport(store, spaceId, plan) {
  const space = store.spaces.find(space => space.id === spaceId);
  for (const { name, entries } of plan.folders) {
    const folder = addFolder(store, spaceId, name);
    folder.open = false;
    // addFolder prepends new folders. Imports follow all existing pins.
    space.pinned.push(space.pinned.shift());
    for (const entry of entries) addEntry(store, spaceId, entry, { folderId: folder.id });
  }
}
