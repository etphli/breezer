// Safari bookmark trees need strings, arrays and dictionaries. Validate the
// framing of other scalar metadata (dates, data, numbers) without retaining it.
export function parseBinaryPlist(buffer) {
  const bytes = new Uint8Array(buffer);
  const trailer = bytes.length - 32;
  const invalid = 'Choose a valid Safari bookmarks plist.';
  function check(ok) {
    if (!ok) throw new Error(invalid);
  }
  check(trailer > 8 && bytes.length <= 8 * 1024 * 1024 &&
    String.fromCharCode(...bytes.subarray(0, 8)) === 'bplist00');

  function uint(start, width) {
    let value = 0;
    for (let i = start; i < start + width; i++) value = value * 256 + bytes[i];
    check(Number.isSafeInteger(value));
    return value;
  }

  const offsetWidth = bytes[trailer + 6];
  const refWidth = bytes[trailer + 7];
  const count = uint(trailer + 8, 8);
  const root = uint(trailer + 16, 8);
  const table = uint(trailer + 24, 8);
  check([1, 2, 4, 8].includes(offsetWidth) && [1, 2, 4, 8].includes(refWidth));
  check(count > 0 && count <= 100000 && root < count && table > 8 && table + count * offsetWidth === trailer);

  // Bound each object by the next physical offset, independent of ID order.
  const offsets = Array.from({ length: count }, (_, i) => uint(table + i * offsetWidth, offsetWidth));
  const sorted = offsets.slice().sort((a, b) => a - b);
  const ends = new Map();
  check(sorted[0] === 8);
  for (let i = 0; i < count; i++) {
    const end = sorted[i + 1] ?? table;
    check(sorted[i] < end);
    ends.set(sorted[i], end);
  }

  const utf16 = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true });
  const ascii = new TextDecoder();
  const visited = new Set();
  let references = 200000;
  let stringBudget = 8 * 1024 * 1024;
  function read(id, depth) {
    check(id < count && depth <= 64 && --references >= 0);
    let pos = offsets[id];
    const end = ends.get(pos);
    const marker = bytes[pos++];
    const kind = marker >> 4;
    let size = marker & 15;
    // Repeated scalar references are common. A second visit to a container
    // would allow cycles or exponential expansion of a shared subtree.
    if (kind === 10 || kind === 13) check(!visited.has(id));
    visited.add(id);
    if (marker === 8 || marker === 9) check(pos === end);
    else if (kind === 1 && size <= 3) check(pos + 2 ** size === end);
    else if (marker === 0x22 || marker === 0x23 || marker === 0x33) {
      check(pos + 2 ** size === end);
      const view = new DataView(buffer, pos);
      check(Number.isFinite(size === 2 ? view.getFloat32(0) : view.getFloat64(0)));
    } else {
      check([4, 5, 6, 10, 13].includes(kind));
      if (size === 15) {
        const lengthMarker = bytes[pos++];
        check(lengthMarker >= 0x10 && lengthMarker <= 0x13);
        const width = 2 ** (lengthMarker & 15);
        check(pos + width <= end);
        size = uint(pos, width);
        pos += width;
      }
      check(size <= 8 * 1024 * 1024);
      if (kind === 4) check(pos + size === end);
      else if (kind === 5 || kind === 6) {
        check(pos + size * (kind === 6 ? 2 : 1) === end && size <= stringBudget);
        stringBudget -= size;
        const data = bytes.subarray(pos, end);
        if (kind === 5) check(data.every(byte => byte < 128));
        let value;
        try {
          value = (kind === 5 ? ascii : utf16).decode(data);
        } catch {
          throw new Error(invalid);
        }
        check(!value.includes('\0'));
        return value;
      } else {
        const slots = kind === 13 ? 2 * size : size;
        check(slots <= references && pos + slots * refWidth === end);
        const child = i => read(uint(pos + i * refWidth, refWidth), depth + 1);
        if (kind === 10) return Array.from({ length: size }, (_, i) => child(i));
        const fields = new Map();
        for (let i = 0; i < size; i++) {
          const key = child(i);
          check(typeof key === 'string' && !fields.has(key));
          fields.set(key, child(size + i));
        }
        return fields;
      }
    }
    return null;
  }

  const result = read(root, 0);
  check(visited.size === count);
  return result;
}
