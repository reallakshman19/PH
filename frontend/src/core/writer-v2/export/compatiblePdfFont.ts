export { resolveBundledAuthoringFace as resolveWriterCatalogFont } from '@/core/pdf-fonts/bundledFontCatalog';
import {loadArchivalFontkit} from '@/core/pdfa/lazyFontkit';
import type {ArchivalFontAssetKey} from '@/core/pdfa/assets/archivalFontBundle';

type Font=import('pdf-lib').PDFFont;
type Document=import('pdf-lib').PDFDocument;
const coverage=new WeakMap<Font,Set<number>>();
export function fontCoversText(font:Font,text:string):boolean{
  let glyphs=coverage.get(font);
  if(!glyphs){glyphs=new Set(font.getCharacterSet());coverage.set(font,glyphs);}
  return [...text].every(c=>c==='\r'||c==='\n'||c==='\t'||glyphs!.has(c.codePointAt(0)!));
}
/** Existing metrically compatible Liberation faces, not a new font package.
 * Use the same selected face for measurement and drawing. */
export function compatibleFontKey(standard:string,bold:boolean,italic:boolean):ArchivalFontAssetKey{
  const family=standard.startsWith('Courier')?'fixed':standard.startsWith('Times')?'serif':'sans';
  const variant=bold&&italic?'BoldItalic':bold?'Bold':italic?'Italic':'Regular';
  return (family+variant) as ArchivalFontAssetKey;
}
export async function embedCompatiblePdfFont(doc:Document,key:ArchivalFontAssetKey,alias=false):Promise<Font>{
  const [{loadArchivalFontAsset},fontkit]=await Promise.all([import('@/core/pdfa/assets/archivalFontBundle'),loadArchivalFontkit()]);
  doc.registerFontkit(fontkit);
  return doc.embedFont(loadArchivalFontAsset(key),{subset:true,...(alias?{features:{liga:false,clig:false}}:{})});
}

