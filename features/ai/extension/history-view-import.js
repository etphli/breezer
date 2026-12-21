// Keep only the fields displayed in History. A visit is identified by its
// canonical URL and original microsecond timestamp, even within one millisecond.
const maxVisits = 100_000;
const maxCharacters = 16 * 1024 * 1024;
export const maxBytes = 16 * 1024 * 1024;

export function review(text, saved) {
  const source = JSON.parse(text)?.['Browser History'];
  if (!Array.isArray(source)) throw new Error('Unsupported format');
  if (source.length > maxVisits) throw new RangeError();
  const keys = new Set(saved.map(item => item.usec + ' ' + item.url));
  let characters = saved.reduce((sum, item) => sum + item.url.length + item.title.length, 0);
  const items = [];
  let invalid = 0, duplicates = 0;
  const now = Date.now() * 1000 + 999;
  for (const entry of source) {
    const raw = entry?.url;
    const usec = entry?.time_usec;
    if (typeof raw !== 'string' || raw.length > 8192 || !/^https?:\/\//i.test(raw) ||
        !URL.canParse(raw) || !Number.isSafeInteger(usec) || usec <= 0 || usec > now ||
        entry.incognito || entry.private) {
      invalid++;
      continue;
    }
    const address = new URL(raw);
    const url = address.href;
    if (address.username || address.password || url.length > 8192) {
      invalid++;
      continue;
    }
    const key = usec + ' ' + url;
    if (keys.has(key)) {
      duplicates++;
      continue;
    }
    keys.add(key);
    const title = typeof entry.title === 'string' ? entry.title.slice(0, 512) : '';
    characters += url.length + title.length;
    if (characters > maxCharacters || keys.size > maxVisits) throw new RangeError();
    items.push({ url, title, usec, time: Math.floor(usec / 1000) });
  }
  return { items: items.sort(newest), invalid, duplicates };
}

const newest = (a, b) => b.usec - a.usec;

// Check the reviewed revision and mutate the dedicated snapshot in one
// transaction. A stale review cannot restore cleared visits or erase new ones.
export function archive(expected, change) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('breezer-imported-history', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('history');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const writing = expected !== undefined;
      const tx = db.transaction('history', writing ? 'readwrite' : 'readonly');
      db.close();
      const store = tx.objectStore('history');
      const read = store.get('archive');
      let snapshot;
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(snapshot);
      read.onsuccess = () => {
        snapshot = read.result ?? { revision: null, items: [] };
        if (!writing) return;
        if (snapshot.revision !== expected) return tx.abort();
        if (change?.clear === true) {
          store.delete('archive');
          return;
        }
        let items;
        if (change?.remove?.length) {
          const key = item => item.usec + ' ' + item.url;
          const selected = new Set(change.remove.map(key));
          items = snapshot.items.filter(item => !selected.has(key(item)));
          if (snapshot.items.length - items.length !== selected.size) return tx.abort();
        } else if (change?.add?.length) {
          items = snapshot.items.concat(change.add).sort(newest);
        } else {
          return tx.abort();
        }
        snapshot = { revision: crypto.randomUUID(), items };
        store.put(snapshot, 'archive');
      };
    };
  });
}
