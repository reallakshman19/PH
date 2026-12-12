import {embeddedOpenTypeTypography} from './embeddedOpenTypeTypography';
import {BUNDLED_PDF_FAMILIES} from '../pdf-fonts/fontCatalogMetadata';
import type {NativeOcrTextRun} from '../ocr/types';
export type NativeFontTypography=Pick<NativeOcrTextRun,'fontFamily'|'bold'|'italic'>;
/** Only explicit, resolved Standard-14 base font names. PDF.js generic
 * serif/sans-serif styles do not prove the actual face or weight. Unknown
 * or unresolved fonts keep their measured size and existing fallback. */
export function standard14Typography(font:unknown):NativeFontTypography|undefined{
 if(!font||typeof font!=='object'||!('name' in font)||typeof font.name!=='string')return;
 const name=font.name.replace(/^[A-Z]{6}\+/u,'');
 const match=/^(Helvetica|Courier)(?:-(Bold|Oblique|BoldOblique))?$|^Times-(Roman|Bold|Italic|BoldItalic)$/u.exec(name);
 if(!match)return;
 const variant=match[2]??match[3]??'';
 const fontFamily=match[1]==='Courier'?'Courier New':match[1]==='Helvetica'?'Helvetica':'Times New Roman';
 return {fontFamily,bold:variant.includes('Bold'),italic:variant.includes('Italic')||variant.includes('Oblique')};
}
/** Resolve explicit common embedded PostScript face names. Do not turn an
 * unknown CID alias or generic sans-serif into a claimed original font. */
export function embeddedFontTypography(font:unknown):NativeFontTypography|undefined{
 if(!font||typeof font!=='object'||!('name' in font)||typeof font.name!=='string')return;
 let name=font.name.replace(/^[A-Z]{6}\+/u,'');
 // Some embedded composite faces retain an explicit family/style followed
 // by a document-local numeric font identifier. Accept only an exact known
 // face and a real embedded composite program; unknown aliases stay unknown.
 if('composite' in font&&font.composite===true&&'data' in font&&font.data instanceof Uint8Array&&font.data.length){
  const wrapped=/^\*(.+)-\d+(?:-Identity-[HV])?$/u.exec(name);
  if(wrapped)name=wrapped[1];
 }
 const match=/^(Arial(?:MT|Narrow)?|Times ?New ?Roman(?:PSMT|PS)?|Calibri|Cambria|Verdana|Tahoma|Courier ?New(?:PSMT|PS)?|Microsoft Sans Serif)(?:[-,]?(BoldItalic|BoldOblique|Bold|Italic|Oblique|Regular)(?:MT)?)?$/u.exec(name);
 if(!match)return;
 const family=match[1].startsWith('ArialNarrow')?'Arial Narrow':match[1].startsWith('Arial')?'Arial':/^Times ?New ?Roman/u.test(match[1])?'Times New Roman':/^Courier ?New/u.test(match[1])?'Courier New':match[1];
 const variant=match[2]??'';
 return {fontFamily:family,bold:variant.includes('Bold'),italic:variant.includes('Italic')||variant.includes('Oblique')};
}
/** A known explicit physical catalog face remains recognizable if the
 * PDF.js proxy does not expose optional sanitized font data. Do not infer
 * families from generic style, prefixes or unknown PostScript names. */
export function explicitBundledFaceTypography(font:unknown):NativeFontTypography|undefined{
 if(!font||typeof font!=='object'||!('name' in font)||typeof font.name!=='string')return;
 const name=font.name.replace(/^[A-Z]{6}\+/u,'').toLowerCase();
 for(const family of BUNDLED_PDF_FAMILIES){
  if(!family.nativeRecovery)continue;
  for(const style of family.styles){
   const ids=[family.id,family.label].flatMap(base=>style==='Regular'?[base,base+'-Regular']:[base+'-'+style,base+style]);
   if(ids.some(id=>id.toLowerCase()===name))return {fontFamily:family.label,bold:style.includes('Bold'),italic:style.includes('Italic')};
  }
 }
}
const typographyCache=new WeakMap<object,NativeFontTypography|undefined>();
export function readNativeFontTypography(page:object,fontName:string|undefined):NativeFontTypography|undefined{
 if(!fontName)return;
 const objects=(page as {commonObjs?:{has:(name:string)=>boolean;get:(name:string)=>unknown}}).commonObjs;
 try{
  if(!objects?.has(fontName))return;
  const face=objects.get(fontName);
  if(!face||typeof face!=='object')return;
  if(typographyCache.has(face))return typographyCache.get(face);
  const actual=standard14Typography(face)??embeddedFontTypography(face)??embeddedOpenTypeTypography((face as {data?:unknown}).data)??explicitBundledFaceTypography(face);
  typographyCache.set(face,actual);
  return actual;
 }catch{return undefined;}
}
