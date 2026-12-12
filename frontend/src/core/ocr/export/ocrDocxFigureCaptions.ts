import type { OcrAnyBlock,OcrPageResult } from '../types';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';

/** Only explicitly classified figure captions can be paired. Use measured
 * display geometry and adjacency, never a nearest-neighbour guess across
 * intervening text. Ambiguous captions remain separate editable blocks. */
export function associateDocxFigureCaptions(page:OcrPageResult,ordered:readonly OcrAnyBlock[],imageIds:ReadonlySet<string>){
 const pairs=new Map<string,OcrAnyBlock>();
 if(!page.viewportTransform||page.geometryProvenance!=='pdf-user-space-v2')return pairs;
 const transform=page.viewportTransform;
 for(let i=0;i+1<ordered.length;i++){
  const image=ordered[i],caption=ordered[i+1];
  if(!imageIds.has(image.id)||caption.type!=='caption'||!/^\s*(?:fig(?:ure)?\.?\s*\d)/iu.test(caption.text??''))continue;
  const a=projectRectWithAffineTransform(image.bbox??image.rect,transform);
  const b=projectRectWithAffineTransform(caption.bbox??caption.rect,transform);
  if(![a.x,a.y,a.width,a.height,b.x,b.y,b.width,b.height].every(Number.isFinite)||a.width<=0||a.height<=0||b.width<=0||b.height<=0)continue;
  const gap=b.y-(a.y+a.height),overlap=Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x);
  // Measured font envelopes may extend slightly beyond visible ink.
  // Without native font evidence keep the original strict rule.
  const size=caption.nativeFontSizePt;
  const tolerance=typeof size==='number'&&Number.isFinite(size)&&size>0?Math.min(size,b.height)/4:0;
  if(gap< -tolerance||gap>b.height||overlap<=0)continue;
  const competing=ordered.some(other=>{
   if(other.id===image.id||!imageIds.has(other.id))return false;
   const r=projectRectWithAffineTransform(other.bbox??other.rect,transform);
   const distance=b.y-(r.y+r.height);
   return distance>= -tolerance&&distance<=b.height&&Math.min(r.x+r.width,b.x+b.width)>Math.max(r.x,b.x);
  });
  if(!competing)pairs.set(image.id,caption);
 }
 return pairs;
}
