import type { PageRect } from '@/core/existing-text/nativeTextClearance';

type Table = { offset: number; length: number };

/** Return per-glyph em-space footprints for embedded bitmap strikes.
 * Unsupported outline/bitmap formats are unknown, not empty. */
export function staticTrueTypeBitmapBounds(bytes: Uint8Array | Uint8ClampedArray): Map<number, PageRect> | undefined {
  if (bytes.length < 12) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p: number) => view.getUint16(p);
  const u32 = (p: number) => view.getUint32(p);
  if (u32(0) !== 0x00010000) return;
  const count = u16(4);
  if (count > 128 || 12 + count * 16 > bytes.length) return;
  const tables = new Map<string, Table>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const name = String.fromCharCode(...bytes.subarray(at, at + 4));
    const offset = u32(at + 8), length = u32(at + 12);
    if (tables.has(name) || offset + length > bytes.length) return;
    tables.set(name, { offset, length });
  }
  if (!['glyf', 'loca', 'head'].every(tag => tables.has(tag))
    || ['COLR', 'SVG ', 'CBDT', 'CBLC', 'sbix', 'bdat', 'bloc', 'fvar'].some(tag => tables.has(tag))) return;
  const result = new Map<number, PageRect>();
  const eblc = tables.get('EBLC'), ebdt = tables.get('EBDT');
  if (!eblc && !ebdt) return result;
  if (!eblc || !ebdt || eblc.length < 8 || ebdt.length < 4
    || u32(eblc.offset) !== 0x00020000 || u32(ebdt.offset) !== 0x00020000) return;
  const strikes = u32(eblc.offset + 4);
  if (strikes > 64 || 8 + strikes * 48 > eblc.length) return;
  let inspected = 0;
  for (let i = 0; i < strikes; i++) {
    const record = eblc.offset + 8 + i * 48;
    const array = u32(record);
    const length = u32(record + 4);
    const count = u32(record + 8);
    const ppemX = bytes[record + 44], ppemY = bytes[record + 45], depth = bytes[record + 46];
    if (!ppemX || !ppemY || ![1, 2, 4, 8].includes(depth) || count > 1024 || count * 8 > length || array + length > eblc.length) return;
    const at = eblc.offset + array;
    for (let j = 0; j < count; j++) {
      const record = at + j * 8;
      const first = u16(record), last = u16(record + 2);
      const offset = u32(record + 4);
      if (first > last || offset < count * 8 || offset + 12 > length) return;
      const head = at + offset;
      // Format 4 has sparse glyph/offset pairs; image formats 1 and 2
      // start with five bytes of horizontal SmallGlyphMetrics.
      const format = u16(head + 2);
      if (u16(head) !== 4 || ![1, 2].includes(format)) return;
      const base = u32(head + 4);
      const entries = u32(head + 8);
      if (base < 4 || base > ebdt.length || entries > last - first + 1
        || offset + 12 + (entries + 1) * 4 > length || (inspected += entries) > 60_000) return;
      let previous = -1;
      for (let k = 0; k < entries; k++) {
        const p = head + 12 + k * 4;
        const id = u16(p);
        if (id < first || id > last || id <= previous) return;
        previous = id;
        const start = base + u16(p + 2);
        const end = base + u16(p + 6);
        if (end > ebdt.length || end - start < 5) return;
        const image = ebdt.offset + start;
        const height = bytes[image], width = bytes[image + 1];
        const payload = format === 1 ? height * Math.ceil(width * depth / 8) : Math.ceil(width * height * depth / 8);
        if (5 + payload > end - start) return;
        if (!width || !height) continue;
        const x = view.getInt8(image + 2), y = view.getInt8(image + 3);
        const next = { left: x / ppemX, bottom: (y - height) / ppemY, right: (x + width) / ppemX, top: y / ppemY };
        const old = result.get(id);
        result.set(id, old ? {
          left: Math.min(old.left, next.left), bottom: Math.min(old.bottom, next.bottom),
          right: Math.max(old.right, next.right), top: Math.max(old.top, next.top),
        } : next);
      }
    }
  }
  return result;
}
