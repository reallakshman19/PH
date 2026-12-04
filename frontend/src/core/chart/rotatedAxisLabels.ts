import type { OcrEnginePageInput } from '../ocr/engines/ocrEngineContract';
import type { RasterizedPdfPage } from '../ocr/pdfPageRasterizer';
import { raceWithAbort } from '../cancellation/operationCancellation';
import { createDefaultTesseractWorker,tesseractJsEngine } from '../ocr/engines/tesseractJsEngine';
import { getOcrProfile } from '../ocr/ocrProfiles';
import type { Label } from './autoCalibration';
import type { Plot } from './rasterChart';
import { isScaleWord,leftAxisMargin,unrotateMarginPoint,marginTextBands,type QuarterTurn } from './rotatedMarginGeometry';

function canvasPng(canvas:HTMLCanvasElement):Promise<Uint8Array>{
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>{if(!blob){reject(new Error('Axis margin encoding failed.'));return;}void blob.arrayBuffer().then(b=>resolve(new Uint8Array(b)),reject);},'image/png'));
}
/** Read a narrow rotated left margin without changing original PDF geometry
 * or the normal OCR result. Both quarter turns are tried in one OCR job. */
export async function readVerticalScaleWords(crop:RasterizedPdfPage,plot:Plot,documentFingerprint:string,signal:AbortSignal):Promise<Label[]>{
 const bitmap=await createImageBitmap(new Blob([Uint8Array.from(crop.imageBytes)],{type:'image/png'}));
 const width=bitmap.width,height=bitmap.height;
 const rect=leftAxisMargin(plot,width,height);
 if(!rect){bitmap.close();return [];}
 const scale=Math.max(1,Math.min(4,Math.ceil(180/rect.width)));
 const turns:QuarterTurn[]=['cw','ccw'];
 const pages:OcrEnginePageInput[]=[];
 const rotated:HTMLCanvasElement[]=[];
 try{
  for(const [index,turn] of turns.entries()){
   signal.throwIfAborted();
   const canvas=document.createElement('canvas');canvas.width=rect.height*scale;canvas.height=rect.width*scale;
   const ctx=canvas.getContext('2d');if(!ctx)throw Error('Canvas unavailable');
   ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
   if(turn==='cw')ctx.setTransform(0,scale,-scale,0,canvas.width,0);
   else ctx.setTransform(0,-scale,scale,0,0,canvas.height);
   ctx.drawImage(bitmap,rect.x,rect.y,rect.width,rect.height,0,0,rect.width,rect.height);
   rotated.push(canvas);
   const imageBytes=await canvasPng(canvas);
   // Synthetic local PDF coordinates for the isolated OCR image, not the
   // actual PDF page. Map returned word centers back using the inverse turn.
   pages.push({pageIndex:index,imageBytes,width:canvas.width,height:canvas.height,rasterWidth:canvas.width,rasterHeight:canvas.height,pixelToPdfTransform:[1,0,0,-1,0,canvas.height]});
  }
 }finally{bitmap.close();}
 signal.throwIfAborted();
 const result=await tesseractJsEngine.recognize({documentFingerprint,profile:{...getOcrProfile('force-ocr'),deskew:false,detectLayout:false,multiPass:false,domainLexicon:'none'},pages,abortSignal:signal});
 signal.throwIfAborted();
 const labels:Label[]=[];
 for(const page of result.pages){
  const index=page.pageIndex??page.pageNumber-1;
  const turn=turns[index],input=pages[index];if(!turn||!input)continue;
  for(const word of page.words??[]){
   const label={text:word.text,...unrotateMarginPoint(rect,turn,word.bbox.x+word.bbox.width/2,input.height-word.bbox.y-word.bbox.height/2,scale,width,height)};
   if(isScaleWord(label)&&label.x>=0&&label.x<plot.left&&label.y>=plot.top&&label.y<=plot.bottom)labels.push(label);
  }
 }
 if(labels.length)return labels;
 // The full margin may mix a title, numeric ticks and a scale word. Isolate
 // actual text rows and use one worker with a single-line layout.
 const startup=createDefaultTesseractWorker('eng');
 const worker=await raceWithAbort(startup,signal,'start vertical axis OCR',()=>{void startup.then(w=>w.terminate()).catch(()=>undefined);});
 let terminated:Promise<void>|undefined;
 const terminate=()=>{terminated??=worker.terminate().catch(()=>undefined);return terminated;};
 const abort=()=>{void terminate();};signal.addEventListener('abort',abort,{once:true});
 try{
  for(const [index,canvas] of rotated.entries()){
   signal.throwIfAborted();
   const context=canvas.getContext('2d');if(!context)continue;
   const pixels=context.getImageData(0,0,canvas.width,canvas.height);
   const bands=marginTextBands(pixels);
   for(const band of bands){
    signal.throwIfAborted();
    const factor=Math.max(1,Math.min(4,Math.ceil(40/band.height))),pad=18;
    const line=document.createElement('canvas');line.width=band.width*factor+2*pad;line.height=band.height*factor+2*pad;
    const ctx=line.getContext('2d');if(!ctx)continue;
    ctx.fillStyle='white';ctx.fillRect(0,0,line.width,line.height);ctx.imageSmoothingQuality='high';
    ctx.drawImage(canvas,band.x,band.y,band.width,band.height,pad,pad,band.width*factor,band.height*factor);
    const image=await canvasPng(line);
    for(const mode of ['7','8']){
     if(worker.setParameters)await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:mode,tessedit_char_whitelist:''}),signal,'configure vertical axis OCR',abort);
     const result=await raceWithAbort(worker.recognize(image,{}, {blocks:true}),signal,'recognize vertical axis line',abort);
     const position=unrotateMarginPoint(rect,turns[index],band.x+band.width/2,band.y+band.height/2,scale,width,height);
     for(const text of (result.data.text??'').split(/\s+/)){
      const label={text,...position};
      if(isScaleWord(label)&&label.x>=0&&label.x<plot.left&&label.y>=plot.top&&label.y<=plot.bottom)labels.push(label);
     }
     if(labels.length)break;
    }
   }
  }
  return labels;
 }finally{signal.removeEventListener('abort',abort);await terminate();}
}
