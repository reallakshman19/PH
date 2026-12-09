import type { Font } from '@pdf-lib/fontkit';
import type { ArchivalFontAssetKey } from '../pdfa/assets/archivalFontBundle';
import { loadArchivalFontkit } from '../pdfa/lazyFontkit';
import { fontHasUsableCharacter, getPreferredBundledFont } from './localFontLibrary';

import { BUNDLED_PDF_FAMILIES, normalizeBundledFamily, lookupBundledFamily, bundledFontStyle, type BundledFontFamily, type BundledFontStyle, type BundledFontCategory } from './fontCatalogMetadata';
export { BUNDLED_PDF_FAMILIES, bundledFontStyle } from './fontCatalogMetadata';
export type { BundledFontFamily, BundledFontStyle, BundledFontCategory } from './fontCatalogMetadata';
type Doc = import('pdf-lib').PDFDocument;
type LoadedFace = {bytes:Uint8Array; outline:Font};
export const editorFontFeatures={kern:false,liga:false,clig:false,calt:false};
const urls=import.meta.glob<string>(['./assets/ibm-plex/*.ttf','./assets/expanded/*.ttf'],{eager:true,query:'?url',import:'default'});
const assets=new Map<string,Promise<LoadedFace>>();
const embedded=new WeakMap<Doc,Map<string,Promise<{font:import('pdf-lib').PDFFont;outline:Font}>>>();
export function loadBundledPdfFace(family:BundledFontFamily,style:BundledFontStyle):Promise<LoadedFace> {
  if(!family.styles.includes(style))return Promise.reject(Error('Font style is not available: '+family.label+' '+style));
  const name=family.id+'-'+style;
  let pending=assets.get(name);
  if(!pending){
    pending=(async()=>{
      const kit=await loadArchivalFontkit();
      let bytes:Uint8Array;
      if(family.origin==='archival'){
        const {loadArchivalFontAsset}=await import('../pdfa/assets/archivalFontBundle');
        bytes=loadArchivalFontAsset(('sans'+style) as ArchivalFontAssetKey);
      }else{
        const path='./assets/'+(family.origin==='plex'?'ibm-plex':'expanded')+'/'+name+'.ttf';
        const url=urls[path];
        if(!url)throw Error('Bundled font asset is missing: '+name);
        const response=await fetch(url);
        if(!response.ok)throw Error('Could not load '+name);
        bytes=new Uint8Array(await response.arrayBuffer());
      }
      return {bytes,outline:kit.create(bytes)};
    })().catch(error=>{assets.delete(name);throw error;});
    assets.set(name,pending);
  }
  return pending;
}
export async function embedBundledPdfFace(doc:Doc,family:BundledFontFamily,style:BundledFontStyle){
  let cache=embedded.get(doc);
  if(!cache){cache=new Map();embedded.set(doc,cache);}
  const name=family.id+'-'+style;
  let pending=cache.get(name);
  if(!pending){
    const owned=cache;
    pending=(async()=>{
      const {bytes,outline}=await loadBundledPdfFace(family,style);
      doc.registerFontkit(await loadArchivalFontkit());
      const font=await doc.embedFont(bytes,{subset:true,features:editorFontFeatures});
      return {font,outline};
    })().catch(error=>{owned.delete(name);throw error;});
    cache.set(name,pending);
  }
  return pending;
}
/** Source-specific alternatives are ordered by real intended family/style.
 * A user preference can change the substitution order, not override a valid
 * original font glyph. Do not silently manufacture italic/bold faces. */
export function bundledRecoveryCandidates(sourceName:string,category:BundledFontCategory,
  style:BundledFontStyle,preferred?:string){
  const name=normalizeBundledFamily(sourceName);
  const matched=BUNDLED_PDF_FAMILIES.find(f=>normalizeBundledFamily(f.id)===name)?.id;
  const metric=name.startsWith('calibri')?'Carlito':name.startsWith('cambria')?'Caladea':
    name.startsWith('arial')||name.startsWith('helvetica')?'LiberationSans':undefined;
  const normal=category==='mono'?['IBMPlexMono']:category==='serif'?['IBMPlexSerif','NotoSerif','Caladea']:
    ['IBMPlexSans','NotoSans','LiberationSans','Carlito'];
  const ids=[preferred,matched,metric,...normal,'NotoSans','NotoSerif','NotoSansMath','NotoSansSymbols2','IBMPlexSans','IBMPlexSerif','IBMPlexMono'];
  return [...new Set(ids)].flatMap(id=>{
    const family=BUNDLED_PDF_FAMILIES.find(f=>f.id===id);
    return family?.nativeRecovery&&family.styles.includes(style)?[{family,style}]:[];
  }).concat(BUNDLED_PDF_FAMILIES.filter(f=>f.category==='symbols'&&!f.styles.includes(style))
    .map(f=>({family:f,style:'Regular' as const})));
}
export async function findBundledRecoveryFace(doc:Doc,sourceName:string,category:BundledFontCategory,
  style:BundledFontStyle,characters:readonly string[],preferred?:string){
  // This resolver writes independent glyphs. Shaping and bidi belong in F04.
  if(!characters.length||characters.some(c=>Array.from(c).length!==1||/[\p{M}\p{C}]/u.test(c)||
    !/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]$/u.test(c)))return;
  for(const {family,style:actualStyle} of bundledRecoveryCandidates(sourceName,category,style,preferred)){
    try{
      const {outline}=await loadBundledPdfFace(family,actualStyle);
      if(!characters.every(c=>fontHasUsableCharacter(outline,c)))continue;
      return {...await embedBundledPdfFace(doc,family,actualStyle),family,style:actualStyle};
    }catch{/* A missing/unusable optional font does not stop editing. */}
  }
}

/** Shared authoring selection: explicit full-style family first, optional
 * coverage-based substitution next. Never select an unshaped complex face
 * as an independent-glyph writer. The actual result includes face and style. */
export async function resolveBundledAuthoringFace(doc:Doc,requestedName:string|undefined,
  bold:boolean,italic:boolean,text:string,standardFamily:string,allowFallback:boolean) {
  const style=bundledFontStyle(bold,italic),requested=lookupBundledFamily(requestedName);
  const chars=[...new Set(Array.from(text.replace(/[\r\n\t]/g,'')))];
  if(requested?.nativeRecovery&&requested.styles.includes(style)){
    try{
      const {outline}=await loadBundledPdfFace(requested,style);
      if(chars.every(c=>fontHasUsableCharacter(outline,c)))
        return {...await embedBundledPdfFace(doc,requested,style),family:requested,style};
    }catch{/* A failed asset load leaves the existing fallback path usable. */}
  }
  if(!allowFallback)return;
  const category=requested?.category??(standardFamily.startsWith('Times')?'serif':standardFamily.startsWith('Courier')?'mono':'sans');
  return findBundledRecoveryFace(doc,requestedName??standardFamily,category,style,chars,await getPreferredBundledFont());
}
