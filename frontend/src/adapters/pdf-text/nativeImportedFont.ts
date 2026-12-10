import { getMutableSubsetResource } from '@/core/pdf-fonts/mutableSubsetResource';
import { listLocalFonts, parseImportedFont, fontHasUsableCharacter } from '@/core/pdf-fonts/localFontLibrary';
import { editorFontFeatures } from '@/core/pdf-fonts/editorPdfFont';
import { inventoryNativeFont, readIdentityTrueTypeProgram, glyphAt, type NativeFontInventory } from './nativeFontInventory';
import type { ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { NativeFontDonor } from './nativeFontDonor';

type Lib=Awaited<ReturnType<typeof pdfLib>>;
type Page=import('pdf-lib').PDFPage;
type Doc=import('pdf-lib').PDFDocument;
const embedded=new WeakMap<Doc,Map<string,Promise<import('pdf-lib').PDFFont>>>();

/** Resolve the user's full face only when physical source identity and
 * common outlines agree. Imported faces never silently replace the style.
 * IndexedDB is shared by the UI and mutation worker; no network request. */
export async function findImportedNativeFont(page:Page, resource:string,
  decoder:ExistingTextFontDecoder|undefined, missing:readonly string[], lib:Lib,
  sourceInventory?:NativeFontInventory):Promise<NativeFontDonor|undefined> {
  if (!decoder || decoder.codeBytes!==2 || !missing.length ||
      missing.some(text=>Array.from(text).length!==1 || /[\p{M}\p{C}]/u.test(text) ||
      !/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]$/u.test(text))) return;
  const key=lib.PDFName.of;
  const root=page.node.Resources()?.lookupMaybe(key('Font'),lib.PDFDict)
    ?.lookupMaybe(key(resource.replace(/^\//,'')),lib.PDFDict);
  if (!root) return;
  const source=await readIdentityTrueTypeProgram(root,lib);
  const inventory=sourceInventory??await inventoryNativeFont(page,resource,decoder,lib);
  if (!source||!inventory) return;
  const child=root.lookupMaybe(key('DescendantFonts'),lib.PDFArray)?.lookup(0);
  const declared=child instanceof lib.PDFDict ? child.lookupMaybe(key('FontDescriptor'),lib.PDFDict)?.lookup(key('FontName')) : undefined;
  const face=inventory.postscriptName || (declared instanceof lib.PDFName ? declared.decodeText().replace(/^[A-Z]{6}\+/,'') : '');
  if (!face) return;
  let records;
  try { records=await listLocalFonts(); } catch { return; }
  for (const record of records) {
    if (record.face!==face) continue;
    try {
      const {outline,info,kit}=await parseImportedFont(record.bytes);
      if (outline.postscriptName!==face || outline.unitsPerEm!==source.font.unitsPerEm ||
          (inventory.subfamilyName && outline.subfamilyName!==inventory.subfamilyName) ||
          !missing.every(text=>fontHasUsableCharacter(outline,text))) continue;
      let anchors=0, mismatch=false;
      const seen=new Set<string>();
      for (const original of inventory.glyphs.values()) {
        if (seen.has(original.text) || Array.from(original.text).length!==1) continue;
        seen.add(original.text);
        if (!outline.hasGlyphForCodePoint(original.text.codePointAt(0)!)) continue;
        const a=glyphAt(source.font,original.gid), b=outline.glyphForCodePoint(original.text.codePointAt(0)!);
        if (!a || a.advanceWidth!==b.advanceWidth || a.path.toSVG()!==b.path.toSVG()) {
          mismatch=true; break;
        }
        if (/^[\p{L}\p{N}]$/u.test(original.text)) anchors++;
      }
      if (mismatch || anchors<2) continue;
      let cache=embedded.get(page.doc);
      if (!cache) { cache=new Map(); embedded.set(page.doc,cache); }
      const create = () => {
        page.doc.registerFontkit(kit);
        return page.doc.embedFont(record.bytes,{subset:info.subset,features:editorFontFeatures});
      };
      // A previously written subset must not be expanded by a retained PDF
      // session. Existing embedded donor glyphs are resolved before this path.
      const font = info.subset
        ? await getMutableSubsetResource(page.doc,cache,record.id,create,font=>font)
        : await (cache.get(record.id) ?? (() => {
            const pending=create();
            cache.set(record.id,pending);
            void pending.catch(()=>{if(cache.get(record.id)===pending)cache.delete(record.id);});
            return pending;
          })());
      const glyphs=new Map<string,{hex:string;width:number}>();
      for (const text of missing) glyphs.set(text,{
        hex:Array.from(font.encodeText(text).asBytes(),byte=>byte.toString(16).padStart(2,'0')).join(''),
        width:font.widthOfTextAtSize(text,1),
      });
      const box=outline.bbox, scale=1000/outline.unitsPerEm;
      const fontBox=[box.minX*scale,box.minY*scale,box.maxX*scale,box.maxY*scale] as const;
      if (!fontBox.every(Number.isFinite)) continue;
      return {ref:font.ref,face, glyphs,anchorCount:anchors,fontBox};
    } catch { /* Local face unavailable or incompatible; normal fallback continues. */ }
  }
}
