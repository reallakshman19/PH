import type { OcrWord,PdfRect } from '../ocr/types';
import type { PdfNativeTextItem } from '../ocr/ocrPdfSourceBridge';
import { projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
/** Keep measured PDF.js text runs intact. Do not fabricate equal-width word
 * positions. IDs refer to original page item ordinal, independent of crop. */
export function nativeTableRuns(items:readonly unknown[],pageIndex:number):OcrWord[]{
 return items.flatMap((item,index)=>{
  if(!item||typeof item!=='object'||!('str' in item))return [];
  const v=item as PdfNativeTextItem;
  if(!v.str?.trim()||!v.transform||v.transform.length<6||!v.transform.every(Number.isFinite)||typeof v.width!=='number'||v.width<=0)return [];
  const [a,b,c,d,x,y]=v.transform,u=Math.hypot(a,b),h=Math.hypot(c,d);
  if(!u||!h)return [];
  const bbox:PdfRect=projectRectWithAffineTransform({x:0,y:0,width:v.width,height:h},[a/u,b/u,c/h,d/h,x,y]);
  return [{id:'native-run-'+pageIndex+'-'+index,pageIndex,text:v.str.trim(),normalizedText:v.str.trim(),confidence:1,bbox,source:'native-pdf' as const}];
 });
}
