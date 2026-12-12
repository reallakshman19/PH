import type {TesseractRecognizeData,TesseractTextNode,TesseractWorkerLike} from './tesseractJsEngine';
import type {OcrEnginePageInput} from './ocrEngineContract';
import type {RasterRuleEvidence} from '../tables/rasterRuledTables';
import {appendSparseCellReadings} from './sparseCellRecovery';
import {selectNormalizedCellTargets,cellInkEnvelope,normalizedCellScales,resolveNormalizedCell,type CropReading,type NumericCellAlternative} from './normalizedCellEvidence';
import {TESSERACT_PSM} from './tesseractPsmStrategy';
import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';
import {MAX_STRAIGHT_RULE_PIXELS} from '../tables/ocrStraightRuleGeometry';
/** Bounded local recovery under the existing optional multi-pass profile.
 * At most two unread cells and one suspicious numeric cell, three small
 * prepared reads per target; primary words and their literal evidence survive. */
export async function recoverNormalizedCells(input:{page:OcrEnginePageInput;data:TesseractRecognizeData;evidence:RasterRuleEvidence;worker:TesseractWorkerLike;signal?:AbortSignal;preserveSpaces:boolean;collectWords:(data:TesseractRecognizeData,includePlainTextFallback?:boolean)=>TesseractTextNode[];confidence:(words:readonly TesseractTextNode[])=>number}):Promise<{data:TesseractRecognizeData;alternatives:NumericCellAlternative[]}>{
 const {page,evidence,worker,signal,collectWords,confidence}=input;let data=input.data;const alternatives:NumericCellAlternative[]=[];
 if(!worker.setParameters||typeof createImageBitmap==='undefined'||typeof OffscreenCanvas==='undefined'||!page.rasterWidth||!page.rasterHeight)return {data,alternatives};
 const targets=selectNormalizedCellTargets(evidence.cellInk??[],collectWords(data,false),evidence.components.map(c=>c.region),evidence.tolerance,page.rasterWidth,page.rasterHeight);
 if(!targets.length)return {data,alternatives};
 let bitmap:ImageBitmap|undefined,canvas:OffscreenCanvas|undefined;
 try{
  throwIfAborted(signal,'inspect unread cell ink');bitmap=await createImageBitmap(new Blob([new Uint8Array(page.imageBytes)]));
  if(bitmap.width!==page.rasterWidth||bitmap.height!==page.rasterHeight)return {data,alternatives};
  await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:TESSERACT_PSM.SINGLE_LINE,preserve_interword_spaces:input.preserveSpaces?'1':'0'}),signal,'configure normalized cell recognition');
  for(const target of targets){
   throwIfAborted(signal,'recognize measured cell');const r=target.rectangle;if(r.width*r.height>MAX_STRAIGHT_RULE_PIXELS)continue;
   canvas=new OffscreenCanvas(r.width,r.height);const c=canvas.getContext('2d',{willReadFrequently:true});if(!c)continue;c.fillStyle='#fff';c.fillRect(0,0,r.width,r.height);c.drawImage(bitmap,r.left,r.top,r.width,r.height,0,0,r.width,r.height);
   const pixels=c.getImageData(0,0,r.width,r.height).data,crop=cellInkEnvelope(pixels,r.width,r.height,r.left,r.top);canvas.width=canvas.height=0;if(!crop)continue;
   const reads:CropReading[]=[];
   for(const scale of normalizedCellScales(crop.height)){
    throwIfAborted(signal,'recognize normalized cell');const pad=Math.ceil(crop.height*scale*.35),width=crop.width*scale+2*pad,height=crop.height*scale+2*pad;if(width*height>MAX_STRAIGHT_RULE_PIXELS)continue;
    canvas=new OffscreenCanvas(width,height);const ctx=canvas.getContext('2d');if(!ctx)continue;ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(bitmap,crop.x,crop.y,crop.width,crop.height,pad,pad,crop.width*scale,crop.height*scale);
    const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());canvas.width=canvas.height=0;
    const {data:observed}=await raceWithAbort(worker.recognize(bytes,{}, {blocks:true}),signal,'recognize normalized cell');reads.push({scale,pad,words:collectWords(observed,false),text:observed.text??'',confidence:observed.confidence??0});
   }
   const result=resolveNormalizedCell(target,crop,reads,dot=>{
    const x0=Math.max(0,Math.floor(dot.x-r.left)),y0=Math.max(0,Math.floor(dot.y-r.top)),x1=Math.min(r.width,Math.ceil(dot.x+dot.width-r.left)),y1=Math.min(r.height,Math.ceil(dot.y+dot.height-r.top));
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){const k=4*(y*r.width+x);if(.299*pixels[k]+.587*pixels[k+1]+.114*pixels[k+2]<150)return true;}return false;
   });
   if(result.words)data=appendSparseCellReadings(data,result.words,[target.cell],confidence);
   if(result.alternative)alternatives.push(result.alternative);
  }
 }catch{throwIfAborted(signal,'recognize measured cells');}
 finally{bitmap?.close();if(canvas)canvas.width=canvas.height=0;}
 return {data,alternatives};
}
