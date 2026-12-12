import type {TesseractRecognizeData,TesseractTextNode,TesseractWorkerLike} from './tesseractJsEngine';
import type {OcrEnginePageInput} from './ocrEngineContract';
import {MAX_STRAIGHT_RULE_PIXELS} from '../tables/ocrStraightRuleGeometry';
import {measureFractionBandsFromRegions,type PixelRect,type FractionLine} from '../layout/fractionBands';
import {corroboratedNumericOperands,type FractionReadings} from './numericFractionEvidence';
import {TESSERACT_PSM} from './tesseractPsmStrategy';
import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';

export interface RasterFractionReview {sourceText:string;sourceIndex?:number;rule:PixelRect;numerator:PixelRect;denominator:PixelRect;readings:FractionReadings;corroboration?:FractionReadings}
/** Symbol geometry, not the potentially clipped OCR line's literal extent. */
function lineEvidence(line:TesseractTextNode,sourceIndex:number):FractionLine|undefined{
 const boxes=(line.words??[]).flatMap(w=>(w.symbols??[]).flatMap(s=>{
  const {x0,y0,x1,y1}=s.bbox??{};
  return typeof x0==='number'&&typeof y0==='number'&&typeof x1==='number'&&typeof y1==='number'&&[x0,y0,x1,y1].every(Number.isFinite)&&x1>x0&&y1>y0?[{x0,y0,x1,y1}]:[];
 }));
 if(!line.text?.trim()||!boxes.length)return;
 const x=Math.min(...boxes.map(b=>b.x0)),y=Math.min(...boxes.map(b=>b.y0));
 return {sourceIndex,text:line.text.trim(),box:{x,y,width:Math.max(...boxes.map(b=>b.x1))-x,height:Math.max(...boxes.map(b=>b.y1))-y}};
}
/** Same prepared raster and existing optional multi-pass recognizer. Recover
 * two independent operand observations per witnessed bar. These remain
 * advisory source evidence; never replace a primary reading, infer a vector
 * mark, execute LaTeX, or label the fraction verified from OCR confidence. */
export async function recoverRasterFractionReview(input:{page:OcrEnginePageInput;data:TesseractRecognizeData;worker:TesseractWorkerLike;lines:readonly TesseractTextNode[];signal?:AbortSignal;preserveSpaces:boolean}):Promise<TesseractRecognizeData>{
 const {page,data,worker,signal}=input;
 if(!page.pixelToPdfTransform||!page.rasterWidth||!page.rasterHeight||page.region||!worker.setParameters||typeof OffscreenCanvas==='undefined'||typeof createImageBitmap==='undefined')return data;
 const width=page.rasterWidth,height=page.rasterHeight;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0)return data;
 const lines=input.lines.flatMap((l,sourceIndex)=>{const e=lineEvidence(l,sourceIndex);return e?[e]:[];});
 if(!lines.some(l=>/[=≈≠≤≥∝]/u.test(l.text)&&l.text.length<=48&&l.box.width<=width*.32))return data;
 let bitmap:ImageBitmap|undefined,canvas:OffscreenCanvas|undefined,crop:OffscreenCanvas|undefined;
 try{
  throwIfAborted(signal,'inspect fraction geometry');
  bitmap=await createImageBitmap(new Blob([new Uint8Array(page.imageBytes)]));
  if(bitmap.width!==width||bitmap.height!==height)return data;
  let budget=MAX_STRAIGHT_RULE_PIXELS;
  const measured=measureFractionBandsFromRegions(width,height,lines,data.rasterRuleEvidence?.components.map(c=>c.region)??[],box=>{
   throwIfAborted(signal,'measure fraction window');
   const count=box.width*box.height;if(count>budget)return;
   budget-=count;
   canvas=new OffscreenCanvas(box.width,box.height);const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return;
   ctx.fillStyle='#fff';ctx.fillRect(0,0,box.width,box.height);ctx.drawImage(bitmap!,box.x,box.y,box.width,box.height,0,0,box.width,box.height);
   const rgba=ctx.getImageData(0,0,box.width,box.height).data,gray=new Uint8Array(count);
   for(let i=0;i<count;i++)gray[i]=Math.round(.299*rgba[4*i]+.587*rgba[4*i+1]+.114*rgba[4*i+2]);
   canvas.width=canvas.height=0;return gray;
  });
  if(!measured.length)return data;
  // Bound the extra OCR work to the two strongest separated rules per page.
  // Every measured region remains reviewable, including any not reread.
  const ordered=measured.slice().sort((a,b)=>b.rule.width-a.rule.width||a.rule.y-b.rule.y||a.rule.x-b.rule.x);
  const reviews:RasterFractionReview[]=[];
  await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.SINGLE_LINE,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure fraction operand recognition');
  const read=async(b:PixelRect)=>{
   throwIfAborted(signal,'recognize fraction operand');
   const scale=Math.max(1,Math.min(4,Math.ceil(36/b.height))),pad=Math.ceil(b.height*scale*.35);
   crop=new OffscreenCanvas(b.width*scale+2*pad,b.height*scale+2*pad);const c=crop.getContext('2d');if(!c)return {text:'',confidence:0};
   c.fillStyle='#fff';c.fillRect(0,0,crop.width,crop.height);c.drawImage(bitmap!,b.x,b.y,b.width,b.height,pad,pad,b.width*scale,b.height*scale);
   const bytes=new Uint8Array(await (await crop.convertToBlob({type:'image/png'})).arrayBuffer());crop.width=crop.height=0;
   const {data:observed}=await raceWithAbort(worker.recognize(bytes,{}, {blocks:true}),signal,'recognize fraction operand');
   return {text:(observed.text??'').trim().slice(0,160),confidence:typeof observed.confidence==='number'&&Number.isFinite(observed.confidence)?Math.max(0,Math.min(100,observed.confidence)):0};
  };
  const readTight=async(b:PixelRect)=>{
   const {data:observed}=await raceWithAbort(worker.recognize(page.imageBytes,{rectangle:{left:b.x,top:b.y,width:b.width,height:b.height}},{blocks:true}),signal,'corroborate numeric fraction operand');
   return {text:(observed.text??'').trim().slice(0,160),confidence:typeof observed.confidence==='number'&&Number.isFinite(observed.confidence)?Math.max(0,Math.min(100,observed.confidence)):0};
  };
  for(const f of ordered.slice(0,2)){
   const numerator=await read(f.numerator),denominator=await read(f.denominator);
   const readings={numerator,denominator};
   // The second preparation is restricted to promising numeric pairs, not
   // every equation. A disagreement remains an advisory raw reading.
   let corroboration:FractionReadings|undefined;
   if(corroboratedNumericOperands(readings,readings)){
    try{corroboration={numerator:await readTight(f.numerator),denominator:await readTight(f.denominator)};}catch{throwIfAborted(signal,'corroborate numeric fraction');}
   }
   reviews.push({sourceIndex:f.line.sourceIndex,sourceText:f.line.text,rule:f.rule,numerator:f.numerator,denominator:f.denominator,readings,...(corroboration?{corroboration}:{})});
  }
  return {...data,rasterFractionReviews:reviews,rasterFractionRegionCount:measured.length};
 }catch{throwIfAborted(signal,'inspect fraction geometry');return data;}
 finally{bitmap?.close();if(canvas)canvas.width=canvas.height=0;if(crop)crop.width=crop.height=0;}
}
