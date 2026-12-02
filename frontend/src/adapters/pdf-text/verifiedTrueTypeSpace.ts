// A positive proof for the narrow case of a plain WinAnsi space in a
// non-symbolic simple TrueType font. Do not infer blank ink from Unicode or
// advance width: a custom font can assign visible artwork to U+0020.
const SPACE_CODE = 0x20;

export function trueTypeHasEmptySpaceOutline(bytes: Uint8Array): boolean {
  try {
    const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (file.getUint32(0) !== 0x00010000) return false; // No CFF or collections.
    const count = file.getUint16(4);
    if (count < 1 || count > 128 || 12 + count * 16 > bytes.length) return false;
    const tables = new Map<string, DataView>();
    for (let i = 0; i < count; i += 1) {
      const entry = 12 + i * 16;
      const tag = String.fromCharCode(...bytes.subarray(entry, entry + 4));
      const offset = file.getUint32(entry + 8);
      const length = file.getUint32(entry + 12);
      if (tables.has(tag) || offset + length > bytes.length) return false;
      tables.set(tag, new DataView(bytes.buffer, bytes.byteOffset + offset, length));
    }

    // Exclude alternate artwork and variable outlines. A format-3 post
    // table supplies no glyph names that could override the cmap mapping.
    if (['COLR', 'SVG ', 'CBDT', 'CBLC', 'EBDT', 'EBLC', 'EBSC', 'bdat', 'bloc',
      'sbix', 'gvar', 'fvar', 'bhed'].some((tag) => tables.has(tag)) ||
      tables.get('post')?.getUint32(0) !== 0x00030000) return false;
    const cmap = tables.get('cmap');
    if (!cmap || cmap.getUint16(0) !== 0) return false;
    const mappings = cmap.getUint16(2);
    if (mappings < 1 || mappings > 32 || 4 + 8 * mappings > cmap.byteLength) return false;
    let space: number | undefined;
    let hasWinOrMac = false;
    for (let i = 0; i < mappings; i += 1) {
      const offset = 4 + i * 8;
      const platform = cmap.getUint16(offset);
      const encoding = cmap.getUint16(offset + 2);
      const winOrMac = (platform === 3 && encoding === 1) || (platform === 1 && encoding === 0);
      if (!winOrMac && !(platform === 0 && encoding <= 3)) return false;
      hasWinOrMac ||= winOrMac;
      const start = cmap.getUint32(offset + 4);
      if (start < 4 + 8 * mappings) return false;
      const format = cmap.getUint16(start);
      if (![0, 4, 6].includes(format)) return false;
      const size = cmap.getUint16(start + 2);
      if (size < 6 || start + size > cmap.byteLength) return false;
      const map = new DataView(cmap.buffer, cmap.byteOffset + start, size);
      const glyph = glyphForSpace(map, format);
      if (glyph === undefined || glyph === 0 || (space !== undefined && space !== glyph)) return false;
      space = glyph;
    }

    const glyphCount = tables.get('maxp')?.getUint16(4);
    const loca = tables.get('loca');
    const glyf = tables.get('glyf');
    const format = tables.get('head')?.getInt16(50);
    if (!hasWinOrMac || space === undefined || glyphCount === undefined ||
        space >= glyphCount || !loca || !glyf || (format !== 0 && format !== 1)) return false;
    const offsetOf = (gid: number) => format === 0 ? loca.getUint16(gid * 2) * 2 : loca.getUint32(gid * 4);
    const start = offsetOf(space);
    // Equal adjacent offsets mean the glyph has no data at all, not just
    // a zero width, a zero bounding box, or an unrecognised contour type.
    return start <= glyf.byteLength && start === offsetOf(space + 1);
  } catch {
    return false; // Missing/truncated/unsupported font data remains protected paint.
  }
}

function glyphForSpace(map: DataView, format: number): number | undefined {
  if (format === 0) return map.byteLength === 262 ? map.getUint8(6 + SPACE_CODE) : undefined;
  if (format === 6) {
    const first = map.getUint16(6);
    const count = map.getUint16(8);
    const slot = SPACE_CODE - first;
    return slot >= 0 && slot < count && map.byteLength === 10 + 2 * count
      ? map.getUint16(10 + 2 * slot) : undefined;
  }

  const segments = map.getUint16(6) / 2;
  if (!Number.isInteger(segments) || segments < 1 || 16 + 8 * segments > map.byteLength) return undefined;
  const endCodes = 14;
  const startCodes = 16 + 2 * segments;
  const deltas = 16 + 4 * segments;
  const offsets = 16 + 6 * segments;
  let previousEnd = -1;
  let found: number | undefined;
  for (let i = 0; i < segments; i += 1) {
    const end = map.getUint16(endCodes + 2 * i);
    const start = map.getUint16(startCodes + 2 * i);
    if (start <= previousEnd || start > end) return undefined;
    previousEnd = end;
    if (SPACE_CODE < start || SPACE_CODE > end) continue;
    const delta = map.getInt16(deltas + 2 * i);
    const rangePosition = offsets + 2 * i;
    const range = map.getUint16(rangePosition);
    if (range === 0) {
      found = (SPACE_CODE + delta) & 0xffff;
    } else {
      const pos = rangePosition + range + 2 * (SPACE_CODE - start);
      if (pos < offsets + 2 * segments || pos % 2 !== 0) return undefined;
      const glyph = map.getUint16(pos);
      found = glyph ? (glyph + delta) & 0xffff : 0;
    }
  }
  return found;
}
