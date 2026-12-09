import { bundledFontStyle, embedBundledPdfFace, findBundledRecoveryFace, loadBundledPdfFace } from '@/core/pdf-fonts/bundledFontCatalog';
import { lookupBundledFamily } from '@/core/pdf-fonts/fontCatalogMetadata';
import { fontHasUsableCharacter, getPreferredBundledFont } from '@/core/pdf-fonts/localFontLibrary';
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

/** Choose one actual face for a complete Writer run. Measurement and drawing
 * both consume the returned PDFFont. Complex shaping remains F04 scope. */
export async function resolveWriterCatalogFont(doc:Document,family:string|undefined,
  bold:boolean,italic:boolean,text:string,standard:string,allowFallback:boolean) {
  const style=bundledFontStyle(bold,italic);
  const requested=lookupBundledFamily(family);
  const chars=[...new Set(Array.from(text.replace(/[\r\n\t]/g,'')))];
  if(requested?.nativeRecovery&&requested.styles.includes(style)){
    try{
      const {outline}=await loadBundledPdfFace(requested,style);
      if(chars.every(c=>fontHasUsableCharacter(outline,c)))
        return {...await embedBundledPdfFace(doc,requested,style),family:requested,style};
    }catch{/* Continue with compatible export fallback. */}
  }
  if(!allowFallback)return;
  const category=requested?.category??(standard.startsWith('Times')?'serif':standard.startsWith('Courier')?'mono':'sans');
  return findBundledRecoveryFace(doc,family??standard,category,style,chars,await getPreferredBundledFont());
}
