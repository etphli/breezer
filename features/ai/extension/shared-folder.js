import { addEntry, addFolder } from './workspace-store.js';

const format = 'breezer.pinned-folder';
const maxBytes = 4 * 1024 * 1024;
const invalid = 'Choose a Breezer pinned folder JSON file.';
const unsafeText = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;

function label(value, limit) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > limit || unsafeText.test(value)) return '';
  return value.trim();
}

// Skip the whole address instead of changing the destination by dropping a
// query or fragment. Never include credentials, file paths or browser pages.
function address(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^https?:\/\/[^/]/i.test(value)
      || /[\s\\?#]/u.test(value) || unsafeText.test(value) || !value.isWellFormed()) return '';
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.href.length > 8192) return '';
  return url.href;
}

function review(name, rows) {
  name = label(name, 80);
  if (!name || !Array.isArray(rows)) throw new Error(invalid);
  if (rows.length > 2000) throw new Error('Choose a folder with up to 2,000 pins.');
  const seen = new Set();
  const pins = [];
  for (const row of rows) {
    const url = address(row?.url);
    const title = label(row?.title, 200);
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    pins.push({ title, url });
  }
  const data = { format, version: 1, name, pins };
  const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  if (file.size > maxBytes) throw new Error('Choose a smaller folder. The file limit is 4 MiB.');
  return { name, pins, file, skipped: rows.length - pins.length };
}

export function reviewFolder(folder) {
  if (folder.kind !== 'folder' || folder.section === 'today') throw new Error('Choose a pinned folder.');
  return review(folder.name, folder.children.map(pin => ({ title: pin.customTitle || pin.title, url: pin.url })));
}

async function fingerprint(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join('.');
}

export async function readFolder(file) {
  if (file.size > maxBytes) throw new Error('Choose a file up to 4 MiB.');
  let data, bytes;
  try {
    bytes = await file.arrayBuffer();
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error(invalid);
  }
  if (data?.format !== format || data.version !== 1) throw new Error(invalid);
  const source = review(data.name, data.pins);
  // A one-time import can skip fields. Rewriting such a file would lose them.
  const writable = !source.skipped && Object.keys(data).length === 4 && data.name === source.name &&
    data.pins.every((pin, i) => Object.keys(pin).length === 2 &&
      pin.url === source.pins[i].url && pin.title === source.pins[i].title);
  return { ...source, fingerprint: await fingerprint(bytes), writable };
}

export function planAppend(source, folder) {
  if (!source.writable) throw new Error('This file contains extra or skipped data. Save a separate copy to keep the original intact.');
  const local = reviewFolder(folder);
  const existing = new Map(source.pins.map(pin => [pin.url, pin.title]));
  const additions = local.pins.filter(pin => !existing.has(pin.url));
  const conflicts = local.pins.filter(pin => existing.has(pin.url) && existing.get(pin.url) !== pin.title);
  return { additions, conflicts, skipped: local.skipped, file: review(source.name, [...source.pins, ...additions]).file };
}

export async function unchanged(handle, source) {
  const file = await handle.getFile();
  return file.size <= maxBytes && await fingerprint(await file.arrayBuffer()) === source.fingerprint;
}

export async function appendReviewed(handle, source, file) {
  if (!source.writable || !await unchanged(handle, source)) return false;
  const stream = await handle.createWritable({ mode: 'exclusive' });
  let committed = false;
  try {
    // Permission prompts and staging can both outlast the reviewed revision.
    if (!await unchanged(handle, source)) return false;
    await stream.write(file);
    if (!await unchanged(handle, source)) return false;
    await stream.close();
    committed = true;
    return true;
  } finally {
    if (!committed) await stream.abort().catch(() => {});
  }
}

export function pinnedFolders(space) {
  return space.pinned.filter(node => node.kind === 'folder' && node.section !== 'today');
}

export function planMerge(space, source, folderId) {
  const folders = pinnedFolders(space);
  const folder = folders.find(item => item.id === folderId);
  if (!folder && (folderId || folders.some(item => item.name === source.name))) {
    throw new Error('Choose a destination folder.');
  }
  const existing = new Set(folder?.children.map(pin => address(pin.url)));
  return source.pins.filter(pin => !existing.has(pin.url));
}

export function mergeFolder(store, spaceId, source, folderId) {
  const space = store.spaces.find(item => item.id === spaceId);
  if (!space) throw new Error('Choose a destination space.');
  const pins = planMerge(space, source, folderId);
  if (!pins.length) return 0;
  if (!folderId) folderId = addFolder(store, spaceId, source.name).id;
  for (const pin of pins) addEntry(store, spaceId, { title: pin.title, url: pin.url }, { folderId });
  return pins.length;
}
