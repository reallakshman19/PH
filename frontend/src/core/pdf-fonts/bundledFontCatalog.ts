import type { Font } from '@pdf-lib/fontkit';
import type { ArchivalFontAssetKey } from '../pdfa/assets/archivalFontBundle';
import { loadArchivalFontkit } from '../pdfa/lazyFontkit';
import { fontHasUsableCharacter } from './localFontLibrary';

export type BundledFontStyle = 'Regular' | 'Bold' | 'Italic' | 'BoldItalic';
export type BundledFontCategory = 'sans' | 'serif' | 'mono' | 'symbols' | 'complex';
type Doc = import('pdf-lib').PDFDocument;
type LoadedFace = {bytes:Uint8Array; outline:Font};
export interface BundledFontFamily {
  id:string;
  label:string;
  category:BundledFontCategory;
  styles:readonly BundledFontStyle[];
  origin:'plex'|'expanded'|'archival';
  license:string;
  /** Complex-script assets are present; native single-glyph editing must
   * not be mistaken for shaped-script support. */
  nativeRecovery:boolean;
}
const all=['Regular','Bold','Italic','BoldItalic'] as const;
const regularBold=['Regular','Bold'] as const;
export const BUNDLED_PDF_FAMILIES:readonly BundledFontFamily[]=[
  {id:'IBMPlexSans',label:'IBM Plex Sans',category:'sans',styles:all,origin:'plex',license:'ibm-plex-ofl.txt',nativeRecovery:true},
  {id:'IBMPlexSerif',label:'IBM Plex Serif',category:'serif',styles:all,origin:'plex',license:'ibm-plex-ofl.txt',nativeRecovery:true},
  {id:'IBMPlexMono',label:'IBM Plex Mono',category:'mono',styles:all,origin:'plex',license:'ibm-plex-ofl.txt',nativeRecovery:true},
  {id:'LiberationSans',label:'Liberation Sans',category:'sans',styles:all,origin:'archival',license:'liberation',nativeRecovery:true},
  {id:'Carlito',label:'Carlito',category:'sans',styles:all,origin:'expanded',license:'carlito-ofl.txt',nativeRecovery:true},
  {id:'Caladea',label:'Caladea',category:'serif',styles:all,origin:'expanded',license:'caladea-ofl.txt',nativeRecovery:true},
  {id:'NotoSans',label:'Noto Sans',category:'sans',styles:all,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true},
  {id:'NotoSerif',label:'Noto Serif',category:'serif',styles:all,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true},
  ...[
    ['NotoSansTamil','Noto Sans Tamil'],['NotoSansDevanagari','Noto Sans Devanagari'],
    ['NotoSansArabic','Noto Sans Arabic'],['NotoSansBengali','Noto Sans Bengali'],
  ].map(([id,label]):BundledFontFamily=>({id,label,category:'complex',styles:regularBold,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:false})),
  ...[['NotoSansSymbols2','Noto Sans Symbols 2'],['NotoSansMath','Noto Sans Math']]
    .map(([id,label]):BundledFontFamily=>({id,label,category:'symbols',styles:['Regular'],origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true})),
];
export const editorFontFeatures={kern:false,liga:false,clig:false,calt:false};
const urls=import.meta.glob<string>(['./assets/ibm-plex/*.ttf','./assets/expanded/*.ttf'],{eager:true,query:'?url',import:'default'});
const assets=new Map<string,Promise<LoadedFace>>();
const embedded=new WeakMap<Doc,Map<string,Promise<{font:import('pdf-lib').PDFFont;outline:Font}>>>();
export function bundledFontStyle(bold:boolean,italic:boolean):BundledFontStyle {
  return bold?(italic?'BoldItalic':'Bold'):(italic?'Italic':'Regular');
}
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
function normalizedFamily(name:string) {
  return name.replace(/^[A-Z]{6}\+/,'').toLowerCase().replace(/[-_\s]/g,'')
    .replace(/(bolditalic|boldoblique|regular|italic|oblique|bold|psmt|mt)$/g,'');
}
/** Source-specific alternatives are ordered by real intended family/style.
 * A user preference can change the substitution order, not override a valid
 * original font glyph. Do not silently manufacture italic/bold faces. */
export function bundledRecoveryCandidates(sourceName:string,category:BundledFontCategory,
  style:BundledFontStyle,preferred?:string){
  const name=normalizedFamily(sourceName);
  const matched=BUNDLED_PDF_FAMILIES.find(f=>normalizedFamily(f.id)===name)?.id;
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
