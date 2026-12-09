import type { PdfFontMetadata } from '@/core/pdf-fonts';
import type { Font, Glyph } from '@pdf-lib/fontkit';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { existingTextCodeWidth, type ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Dict = import('pdf-lib').PDFDict;
type Page = import('pdf-lib').PDFPage;
export interface VerifiedSourceGlyph {
  code: number;
  gid: number;
  text: string;
  hex: string;
  width: number;
}
export interface NativeFontInventory {
  postscriptName: string;
  familyName: string;
  subfamilyName: string;
  glyphs: ReadonlyMap<number, VerifiedSourceGlyph>;
  unavailableCodes: readonly number[];
}

type Program = { font: Font; gid: (code: number) => number | undefined };
const parsedFonts = new WeakMap<Dict, Promise<Program | undefined>>();

/** A Type0 font uses character code -> CID -> GID. Identity-H is not a
 * Unicode encoding; only the PDF's ToUnicode map supplies Unicode. */
export async function readIdentityTrueTypeProgram(fontDict: Dict, lib: Lib): Promise<Program | undefined> {
  const existing = parsedFonts.get(fontDict);
  if (existing) return existing;
  const pending = (async () => {
    const key = lib.PDFName.of;
    if (fontDict.lookup(key('Subtype')) !== key('Type0') ||
        fontDict.lookup(key('Encoding')) !== key('Identity-H')) return;
    const descendants = fontDict.lookupMaybe(key('DescendantFonts'), lib.PDFArray);
    if (!descendants || descendants.size() !== 1) return;
    const child = descendants.lookup(0);
    if (!(child instanceof lib.PDFDict) || child.lookup(key('Subtype')) !== key('CIDFontType2')) return;
    const descriptor = child.lookupMaybe(key('FontDescriptor'), lib.PDFDict);
    const stream = descriptor?.lookup(key('FontFile2'));
    if (!(stream instanceof lib.PDFRawStream)) return;
    const mapping = child.lookup(key('CIDToGIDMap'));
    let gid: Program['gid'];
    if (!mapping || mapping === key('Identity')) gid = code => code;
    else if (mapping instanceof lib.PDFRawStream) {
      const bytes = lib.decodePDFRawStream(mapping).decode();
      if (bytes.length % 2 !== 0) return;
      gid = code => code >= 0 && code * 2 + 1 < bytes.length ?
        (bytes[code * 2] << 8) | bytes[code * 2 + 1] : undefined;
    } else return;
    const bytes = lib.decodePDFRawStream(stream).decode();
    const kit = await loadArchivalFontkit();
    const font = kit.create(Uint8Array.from(bytes));
    // Some fontkit declarations omit getGlyph even though the actual
    // TrueType implementation exposes it. Check the runtime contract.
    if (typeof (font as Font & { getGlyph?: unknown }).getGlyph !== 'function' ||
        !Number.isFinite(font.unitsPerEm) || font.unitsPerEm <= 0) return;
    return { font, gid };
  })().catch(() => undefined);
  parsedFonts.set(fontDict, pending);
  return pending;
}

export function glyphAt(font: Font, gid: number): Glyph | undefined {
  if (!Number.isSafeInteger(gid) || gid <= 0) return;
  try {
    const glyph = (font as Font & { getGlyph(id: number): Glyph }).getGlyph(gid);
    return glyph?.id === gid ? glyph : undefined;
  } catch { return; }
}

export function usableGlyph(glyph: Glyph, text: string) {
  // A space is a valid nonpainting glyph. Do not confuse .notdef, a
  // stripped subset outline, or a zero-length path with a printable glyph.
  const path = glyph.path.toSVG();
  const blank = /^\p{Zs}+$/u.test(text);
  if (blank) return !path.trim() && glyph.advanceWidth > 0;
  const box = glyph.bbox;
  return !!path.trim() && [box.minX, box.minY, box.maxX, box.maxY].every(Number.isFinite) &&
    box.maxX > box.minX && box.maxY > box.minY;
}

/** Read actual mapped glyphs for one physical font dictionary. Never assume
 * the family name, ToUnicode, /W or a nonzero GID alone proves availability.
 * Unknown encoding classes stay on their existing supported edit paths. */
const inventories = new WeakMap<Dict, WeakMap<ExistingTextFontDecoder, Promise<NativeFontInventory | undefined>>>();

export async function inventoryNativeFont(page: Page, resourceName: string,
  decoder: ExistingTextFontDecoder | undefined, lib: Lib): Promise<NativeFontInventory | undefined> {
  if (!decoder || decoder.codeBytes !== 2) return;
  const key = lib.PDFName.of;
  const fonts = page.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict);
  const dict = fonts?.lookupMaybe(key(resourceName.replace(/^\//, '')), lib.PDFDict);
  if (!dict) return;
  let byDecoder = inventories.get(dict);
  if (!byDecoder) { byDecoder = new WeakMap(); inventories.set(dict, byDecoder); }
  let pending = byDecoder.get(decoder);
  if (!pending) { pending = buildInventory(dict, decoder, lib); byDecoder.set(decoder, pending); }
  return pending;
}

async function buildInventory(dict: Dict, decoder: ExistingTextFontDecoder, lib: Lib): Promise<NativeFontInventory | undefined> {
  const program = await readIdentityTrueTypeProgram(dict, lib);
  if (!program) return;
  const { font } = program;
  const glyphs = new Map<number, VerifiedSourceGlyph>();
  const unavailableCodes: number[] = [];
  for (const [code, text] of decoder.toUnicode) {
    try {
      const gid = Number.isSafeInteger(code) && code >= 0 && code <= 65535 ? program.gid(code) : undefined;
      const glyph = gid === undefined ? undefined : glyphAt(font, gid);
      const width = existingTextCodeWidth(decoder, code);
      if (!text || gid === undefined || !glyph || !usableGlyph(glyph, text) ||
          width === null || !Number.isFinite(width) || width < 0) {
        unavailableCodes.push(code); continue;
      }
      glyphs.set(code, { code, gid, text, hex: code.toString(16).padStart(4, '0'), width });
    } catch { unavailableCodes.push(code); }
  }
  // Some valid embedded subsets omit the optional name table altogether.
  // Fontkit's name accessors can throw in that case. Glyph availability is
  // independent of those names and the caller retains PDF descriptor identity.
  const name = (key: 'postscriptName' | 'familyName' | 'subfamilyName') => {
    try { return font[key] ?? ''; } catch { return ''; }
  };
  return { postscriptName: name('postscriptName'), familyName: name('familyName'),
    subfamilyName: name('subfamilyName'), glyphs, unavailableCodes };
}

/** Keep the exact observed encoding for identical Unicode when possible.
 * Other glyphs may be taken from the same verified physical resource. */
export function mergeVerifiedSourceGlyphs(
  observed: ReadonlyMap<string, { hex: string; width: number }>,
  inventory: NativeFontInventory | undefined,
): ReadonlyMap<string, { hex: string; width: number }> {
  if (!inventory) return observed;
  const result = new Map<string, { hex: string; width: number }>();
  for (const glyph of inventory.glyphs.values()) {
    if (!result.has(glyph.text)) result.set(glyph.text, glyph);
  }
  for (const [text, glyph] of observed) {
    if (inventory.glyphs.get(Number.parseInt(glyph.hex, 16))?.text === text) result.set(text, glyph);
  }
  return result;
}

/** Narrow only the write/measurement map, never the reader's ToUnicode
 * decoding map. Preserve original PDF advances and the embedded face name. */
export async function verifiedNativeFontMetadata(page: Page, metadata: PdfFontMetadata,
  decoder: ExistingTextFontDecoder | undefined, lib: Lib): Promise<PdfFontMetadata> {
  if (!metadata.cMap) return metadata;
  const inventory = await inventoryNativeFont(page, metadata.resourceName, decoder, lib);
  if (!inventory) return metadata;
  const cidToUnicode = new Map<number, string>();
  const unicodeToCid = new Map<string, number>();
  for (const [code, glyph] of inventory.glyphs) {
    cidToUnicode.set(code, glyph.text);
    // Maintain the original inverse choice where it is still usable.
    if (!unicodeToCid.has(glyph.text) || metadata.cMap.unicodeToCid.get(glyph.text) === code)
      unicodeToCid.set(glyph.text, code);
  }
  return { ...metadata, cMap: { ...metadata.cMap, cidToUnicode, unicodeToCid,
    hasLigatures: [...unicodeToCid.keys()].some(text => text.length > 1) } };
}
