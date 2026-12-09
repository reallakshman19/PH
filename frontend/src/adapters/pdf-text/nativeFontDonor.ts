import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import { buildExistingTextResourceDecoders } from './PdfLibExistingTextFontDecoders';
import { inventoryNativeFont, readIdentityTrueTypeProgram, glyphAt, type NativeFontInventory, type VerifiedSourceGlyph } from './nativeFontInventory';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Page = import('pdf-lib').PDFPage;
type Dict = import('pdf-lib').PDFDict;
type Ref = import('pdf-lib').PDFRef;
type Doc = import('pdf-lib').PDFDocument;
type Candidate = { page: Page; name: string; dict: Dict; ref: Ref; declaredFace: string };
type GlyphCode = { hex: string; width: number };

function declaredFace(dict: Dict, lib: Lib): string {
  const key = lib.PDFName.of;
  const child = dict.lookupMaybe(key('DescendantFonts'), lib.PDFArray)?.lookup(0);
  const descriptor = child instanceof lib.PDFDict ? child.lookupMaybe(key('FontDescriptor'), lib.PDFDict) : undefined;
  const raw = descriptor?.lookup(key('FontName')) ?? dict.lookup(key('BaseFont'));
  return raw instanceof lib.PDFName ? raw.decodeText().replace(/^[A-Z]{6}\+/, '') : '';
}

const indexes = new WeakMap<Doc, Candidate[]>();
function documentCandidates(doc: Doc, lib: Lib): Candidate[] {
  const cached = indexes.get(doc);
  if (cached) return cached;
  const result: Candidate[] = [], seen = new Set<Dict>();
  const key = lib.PDFName.of;
  for (const page of doc.getPages()) {
    try {
      const fonts = page.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict);
      for (const [name, ref] of fonts?.entries() ?? []) {
        if (!(ref instanceof lib.PDFRef)) continue;
        const dict = fonts!.lookupMaybe(name, lib.PDFDict);
        if (!dict || seen.has(dict)) continue;
        seen.add(dict);
        if (dict.lookup(key('Subtype')) !== key('Type0') || dict.lookup(key('Encoding')) !== key('Identity-H')) continue;
        result.push({page, name:name.decodeText(), dict, ref, declaredFace:declaredFace(dict,lib)});
      }
    } catch { /* Invalid unrelated resources cannot supply a donor. */ }
  }
  indexes.set(doc,result);
  return result;
}

const pageDecoders = new WeakMap<Dict, ReturnType<typeof buildExistingTextResourceDecoders>>();
function decoderFor(candidate: Candidate, lib: Lib) {
  const resources = candidate.page.node.Resources();
  if (!resources) return;
  let decoders = pageDecoders.get(resources);
  if (!decoders) {
    decoders = buildExistingTextResourceDecoders(resources,lib);
    pageDecoders.set(resources,decoders);
  }
  return decoders[candidate.name];
}

function byText(inventory: NativeFontInventory) {
  const map = new Map<string, VerifiedSourceGlyph>();
  for (const glyph of inventory.glyphs.values()) if (!map.has(glyph.text)) map.set(glyph.text,glyph);
  return map;
}

export interface NativeFontDonor {
  ref: Ref;
  face: string;
  glyphs: ReadonlyMap<string,GlyphCode>;
  anchorCount: number;
  fontBox: readonly [number,number,number,number];
}

/** Same-name resources alone do not establish a match. Require comparable
 * real outlines and advances from both programs and reject any conflicting
 * shared glyph. Do not infer identity from a resource alias or substitute
 * an incompatible style. A failed donor match leaves normal fallback usable.
 * The existing writer accepts one additional resource per source show. */
export async function findNativeFontDonor(page: Page, resource: string,
  decoder: ExistingTextFontDecoder | undefined, missing: readonly string[], lib: Lib,
  sourceInventory?: NativeFontInventory): Promise<NativeFontDonor | undefined> {
  if (!decoder || decoder.codeBytes !== 2 || !missing.length ||
      missing.some(text => Array.from(text).length !== 1 || /[\p{M}\p{C}]/u.test(text) ||
        !/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]$/u.test(text))) return;
  const key = lib.PDFName.of;
  const source = page.node.Resources()?.lookupMaybe(key('Font'),lib.PDFDict)
    ?.lookupMaybe(key(resource.replace(/^\//,'')),lib.PDFDict);
  if (!source) return;
  const inventory = sourceInventory ?? await inventoryNativeFont(page,resource,decoder,lib);
  const sourceProgram = await readIdentityTrueTypeProgram(source,lib);
  if (!inventory || !sourceProgram) return;
  const declared = declaredFace(source,lib);
  const originals = byText(inventory);
  const anchors = [...originals.values()].filter(g => /^\p{L}$/u.test(g.text) || /^\p{N}$/u.test(g.text));
  if (anchors.length < 2) return;
  for (const candidate of documentCandidates(page.doc,lib)) {
    if (candidate.dict === source) continue;
    // Prefer the declared exact face for stripped-name subsets; where real
    // embedded names exist, they take precedence over generic PDF names.
    if (!inventory.postscriptName && (!declared || declared !== candidate.declaredFace)) continue;
    try {
      const candidateDecoder = decoderFor(candidate,lib);
      if (!candidateDecoder || candidateDecoder.codeBytes !== 2) continue;
      const donor = await inventoryNativeFont(candidate.page,candidate.name,candidateDecoder,lib);
      if (!donor) continue;
      if (inventory.postscriptName && donor.postscriptName) {
        if (inventory.postscriptName !== donor.postscriptName ||
            inventory.subfamilyName !== donor.subfamilyName) continue;
      } else if (!declared || candidate.declaredFace !== declared) continue;
      const donorGlyphs = byText(donor);
      if (!missing.every(text => donorGlyphs.has(text))) continue;
      const program = await readIdentityTrueTypeProgram(candidate.dict,lib);
      if (!program || program.font.unitsPerEm !== sourceProgram.font.unitsPerEm) continue;
      let matched = 0, incompatible = false;
      for (const original of originals.values()) {
        const other = donorGlyphs.get(original.text);
        if (!other) continue;
        const a = glyphAt(sourceProgram.font,original.gid), b = glyphAt(program.font,other.gid);
        if (!a || !b || a.advanceWidth !== b.advanceWidth ||
            a.path.toSVG() !== b.path.toSVG() || Math.abs(original.width-other.width)>1e-6) {
          incompatible = true; break;
        }
        if (/^[\p{L}\p{N}]$/u.test(original.text)) matched++;
      }
      if (incompatible || matched < 2) continue;
      const glyphs = new Map<string,GlyphCode>();
      for (const text of missing) {
        const glyph = donorGlyphs.get(text)!;
        glyphs.set(text,{hex:glyph.hex,width:glyph.width});
      }
      const box = program.font.bbox, scale = 1000/program.font.unitsPerEm;
      const fontBox = [box.minX*scale,box.minY*scale,box.maxX*scale,box.maxY*scale] as const;
      if (!fontBox.every(Number.isFinite)) continue;
      return {ref:candidate.ref,face:donor.postscriptName || candidate.declaredFace,glyphs,anchorCount:matched,fontBox};
    } catch { /* Try another candidate or the existing substitute path. */ }
  }
}
