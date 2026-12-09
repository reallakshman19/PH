import { readIdentityTrueTypeProgram, usableGlyph } from './nativeFontInventory';
import type { ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Page = import('pdf-lib').PDFPage;
type Ref = import('pdf-lib').PDFRef;
type Dict = import('pdf-lib').PDFDict;
type GlyphCode = { hex: string; width: number };

function unicodeHex(text: string): string {
  return Array.from({length:text.length}, (_, i) => text.charCodeAt(i).toString(16).padStart(4,'0')).join('');
}

/** Canonical two-byte ToUnicode CMap. Preserve the old mappings, including
 * multi-codepoint ligatures and supplementary Unicode values. */
export function serializeIdentityUnicodeMap(mapping: ReadonlyMap<number, string>): string {
  const entries = [...mapping].sort(([a],[b]) => a-b);
  if (entries.some(([code,text]) => !Number.isSafeInteger(code) || code < 0 || code > 65535 || !text))
    throw Error('Invalid Identity-H Unicode mapping.');
  const lines = ['/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /PH-Source-UCS def', '/CMapType 2 def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange'];
  for (let i=0; i<entries.length; i+=100) {
    const chunk=entries.slice(i,i+100);
    lines.push(chunk.length+' beginbfchar', ...chunk.map(([code,text]) =>
      '<'+code.toString(16).padStart(4,'0')+'> <'+unicodeHex(text)+'>'), 'endbfchar');
  }
  return [...lines,'endcmap','CMapName currentdict /CMap defineresource pop','end','end',''].join('\n');
}

const aliases = new WeakMap<Dict, Map<string, Ref>>();

/** Recover glyphs present in an actual Identity-H TrueType program but absent
 * from the PDF's Unicode map. Reuse the existing font program, never modify
 * its shared dictionaries or embed a second copy of its outlines.
 * The current writer can install one alternative font per show. Therefore
 * return a plan only when every requested missing glyph is recoverable here. */
export async function augmentNativeSourceFont(page: Page, resource: string,
  decoder: ExistingTextFontDecoder | undefined, missing: readonly string[], lib: Lib):
  Promise<{ ref: Ref; glyphs: ReadonlyMap<string, GlyphCode> } | undefined> {
  if (!decoder || decoder.codeBytes !== 2 || !missing.length) return;
  const key = lib.PDFName.of;
  const root = page.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict)
    ?.lookupMaybe(key(resource.replace(/^\//,'')), lib.PDFDict);
  if (!root) return;
  const program = await readIdentityTrueTypeProgram(root, lib);
  if (!program) return;
  const descendants = root.lookupMaybe(key('DescendantFonts'), lib.PDFArray);
  const child = descendants?.lookup(0);
  if (!(child instanceof lib.PDFDict)) return;
  const cidMap = child.lookup(key('CIDToGIDMap'));
  // Explicit nonidentity CID maps need a separate new-CID allocator. Do not
  // assign a GID as a CID in that case.
  if (cidMap && cidMap !== key('Identity')) return;
  const { font } = program;
  const glyphs = new Map<string,GlyphCode>();
  const additions = new Map<number,{text:string;width:number;needsWidth:boolean}>();
  try {
  for (const text of new Set(missing)) {
    if (Array.from(text).length !== 1 || !/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]$/u.test(text)
        || /[\p{M}\p{C}]/u.test(text)) return;
    const cp = text.codePointAt(0)!;
    if (!font.hasGlyphForCodePoint(cp)) return;
    const glyph = font.glyphForCodePoint(cp), code = glyph.id;
    if (!Number.isSafeInteger(code) || code <= 0 || code > 65535 ||
        decoder.toUnicode.has(code) || additions.has(code) || !usableGlyph(glyph,text)) return;
    const explicit = decoder.widths.get(code);
    const width = explicit ?? glyph.advanceWidth/font.unitsPerEm;
    if (!Number.isFinite(width) || width < 0) return;
    additions.set(code,{text,width,needsWidth:explicit === undefined});
    glyphs.set(text,{hex:code.toString(16).padStart(4,'0'),width});
  }
  } catch { return; } // A valid subset may omit its optional cmap table.
  let cache=aliases.get(root);
  if (!cache) { cache=new Map(); aliases.set(root,cache); }
  const fingerprint=JSON.stringify([...additions].sort(([a],[b])=>a-b));
  let ref=cache.get(fingerprint);
  if (!ref) {
    const ctx=page.doc.context;
    const mapping=new Map(decoder.toUnicode);
    for (const [code,value] of additions) mapping.set(code,value.text);
    const newRoot=root.clone(ctx), newChild=child.clone(ctx);
    const widths=child.lookupMaybe(key('W'),lib.PDFArray)?.clone(ctx) ?? ctx.obj([]);
    for (const [code,value] of additions) if (value.needsWidth) {
      widths.push(lib.PDFNumber.of(code));
      widths.push(ctx.obj([value.width*1000]));
    }
    newChild.set(key('W'),widths);
    newRoot.set(key('DescendantFonts'),ctx.obj([ctx.register(newChild)]));
    newRoot.set(key('ToUnicode'),ctx.register(ctx.flateStream(serializeIdentityUnicodeMap(mapping))));
    ref=ctx.register(newRoot);
    cache.set(fingerprint,ref);
  }
  return {ref,glyphs};
}
