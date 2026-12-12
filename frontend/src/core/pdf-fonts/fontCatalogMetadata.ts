export type BundledFontStyle = 'Regular' | 'Bold' | 'Italic' | 'BoldItalic';
export type BundledFontCategory = 'sans' | 'serif' | 'mono' | 'symbols' | 'complex';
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
  {id:'Tinos',label:'Tinos',category:'serif',styles:all,origin:'expanded',license:'tinos-ofl.txt',nativeRecovery:true},
  {id:'Cousine',label:'Cousine',category:'mono',styles:all,origin:'expanded',license:'cousine-ofl.txt',nativeRecovery:true},
  {id:'NotoSans',label:'Noto Sans',category:'sans',styles:all,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true},
  {id:'NotoSerif',label:'Noto Serif',category:'serif',styles:all,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true},
  ...[
    ['NotoSansTamil','Noto Sans Tamil'],['NotoSansDevanagari','Noto Sans Devanagari'],
    ['NotoSansArabic','Noto Sans Arabic'],['NotoSansBengali','Noto Sans Bengali'],
  ].map(([id,label]):BundledFontFamily=>({id,label,category:'complex',styles:regularBold,origin:'expanded',license:'noto-ofl.txt',nativeRecovery:false})),
  ...[['NotoSansSymbols2','Noto Sans Symbols 2'],['NotoSansMath','Noto Sans Math']]
    .map(([id,label]):BundledFontFamily=>({id,label,category:'symbols',styles:['Regular'],origin:'expanded',license:'noto-ofl.txt',nativeRecovery:true})),
];

// This lightweight module is shared by all UI selectors; no font bytes or loader.
export function normalizeBundledFamily(name:string) {
  return name.split(',')[0].replace(/["']/g,'').trim().replace(/^[A-Z]{6}\+/i,'')
    .toLowerCase().replace(/^pdf hub /,'').replace(/[-_\s]/g,'')
    .replace(/(?:bolditalic|boldoblique|regular|italic|oblique|bold)(?:mt)?$|(?:psmt|mt)$/g,'');
}
export function lookupBundledFamily(name:string|undefined) {
  if(!name)return undefined;
  const normalized=normalizeBundledFamily(name);
  return BUNDLED_PDF_FAMILIES.find(f=>normalizeBundledFamily(f.id)===normalized);
}
export function bundledFontStyle(bold:boolean,italic:boolean):BundledFontStyle {
  return bold?(italic?'BoldItalic':'Bold'):(italic?'Italic':'Regular');
}

/** Exact source-family metric alternatives, not a claim of identical glyph
 * outlines. Never infer a metric match from a prefix (e.g. Arial Narrow). */
export function metricCompatibleBundledFamily(name:string|undefined):BundledFontFamily|undefined {
  if(!name)return undefined;
  const normalized=normalizeBundledFamily(name);
  const aliases:Record<string,string>={arial:'LiberationSans',helvetica:'LiberationSans',calibri:'Carlito',cambria:'Caladea',timesnewroman:'Tinos',timesnewromanps:'Tinos',timesroman:'Tinos',times:'Tinos',couriernew:'Cousine',couriernewps:'Cousine',courier:'Cousine'};
  return BUNDLED_PDF_FAMILIES.find(f=>f.id===aliases[normalized]);
}
