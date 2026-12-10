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
 const name=font.name.replace(/^[A-Z]{6}\+/u,'');
 const match=/^(Arial(?:MT|Narrow)?|TimesNewRoman(?:PSMT|PS)?|Calibri|Cambria|Verdana|Tahoma|CourierNew(?:PSMT|PS)?)(?:[-,]?(BoldItalic|BoldOblique|Bold|Italic|Oblique|Regular)(?:MT)?)?$/u.exec(name);
 if(!match)return;
 const family=match[1].startsWith('ArialNarrow')?'Arial Narrow':match[1].startsWith('Arial')?'Arial':match[1].startsWith('TimesNewRoman')?'Times New Roman':match[1].startsWith('CourierNew')?'Courier New':match[1];
 const variant=match[2]??'';
 return {fontFamily:family,bold:variant.includes('Bold'),italic:variant.includes('Italic')||variant.includes('Oblique')};
}
export function readNativeFontTypography(page:object,fontName:string|undefined):NativeFontTypography|undefined{
 if(!fontName)return;
 const objects=(page as {commonObjs?:{has:(name:string)=>boolean;get:(name:string)=>unknown}}).commonObjs;
 try{return objects?.has(fontName)?(standard14Typography(objects.get(fontName))??embeddedFontTypography(objects.get(fontName))):undefined;}catch{return undefined;}
}
