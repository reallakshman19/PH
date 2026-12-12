import type { NativeFontTypography } from './nativeStandard14Typography';
import type { OcrWord,PdfRect } from '../ocr/types';
import type { PdfNativeTextItem } from '../ocr/ocrPdfSourceBridge';
import { projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
export interface NativeTableRun extends OcrWord { nativeRun:{baseline:[number,number];axis:[number,number];height:number;advance:number;leadingSpace:boolean;trailingSpace:boolean;typography?:NativeFontTypography};parentRunId?:string }
/** Keep measured PDF.js text runs intact. Do not fabricate equal-width word
 * positions. IDs refer to original page item ordinal, independent of crop. */
export function nativeTableRuns(items:readonly unknown[],pageIndex:number,resolveFont?:(name:string|undefined)=>NativeFontTypography|undefined):NativeTableRun[]{
 return items.flatMap((item,index)=>{
  if(!item||typeof item!=='object'||!('str' in item))return [];
  const v=item as PdfNativeTextItem;
  if(!v.str?.trim()||!v.transform||v.transform.length<6||!v.transform.every(Number.isFinite)||typeof v.width!=='number'||!Number.isFinite(v.width)||v.width<0||(v.width===0&&!/^\p{M}+$/u.test(v.str.trim())))return [];
  // A combining glyph can have a measured origin and zero advance. Preserve
  // that evidence without inventing a positive width or rejecting the page.
  const [a,b,c,d,x,y]=v.transform,u=Math.hypot(a,b),h=Math.hypot(c,d);
  if(!u||!h)return [];
  const bbox:PdfRect=projectRectWithAffineTransform({x:0,y:0,width:v.width,height:h},[a/u,b/u,c/h,d/h,x,y]);
  const typography=resolveFont?.(v.fontName);
  return [{id:'native-run-'+pageIndex+'-'+index,pageIndex,text:v.str.trim(),normalizedText:v.str.trim(),confidence:1,bbox,source:'native-pdf' as const,nativeRun:{baseline:[x,y] as [number,number],axis:[a/u,b/u] as [number,number],height:h,advance:v.width,leadingSpace:/^\s/u.test(v.str),trailingSpace:/\s$/u.test(v.str),...(typography?{typography}:{})}}];
 });
}
