import { raceWithAbort } from '../cancellation/operationCancellation';
import { createDefaultTesseractWorker } from '../ocr/engines/tesseractJsEngine';
import type { RasterizedPdfPage } from '../ocr/pdfPageRasterizer';
import { parseTick,type Label } from './autoCalibration';
import { chartPixels } from './rasterChartClient';
import type { Plot } from './rasterChart';
import { gridTickCrops } from './gridTickGeometry';
const encode=(canvas:HTMLCanvasElement):Promise<Uint8Array>=>new Promise((resolve,reject)=>canvas.toBlob(blob=>{if(!blob){reject(Error('Tick crop encoding failed.'));return;}void blob.arrayBuffer().then(b=>resolve(new Uint8Array(b)),reject);},'image/png'));
/** OCR isolated tick labels with the bundled Tesseract worker. Grid geometry
 * suggests where to read; no values are inferred from tick spacing. */
export async function readGridTickLabels(crop:RasterizedPdfPage,plot:Plot,axes:readonly ('x'|'y')[],horizontalScale:boolean,signal:AbortSignal):Promise<Label[]>{
 const pixels=await chartPixels(crop);signal.throwIfAborted();
 const rectangles=gridTickCrops(pixels,plot,axes);
 if(!rectangles.length&&!horizontalScale)return [];
 const source=document.createElement('canvas');source.width=pixels.width;source.height=pixels.height;
 const context=source.getContext('2d');if(!context)throw Error('Chart canvas unavailable.');
 const image=context.createImageData(pixels.width,pixels.height);image.data.set(pixels.data);context.putImageData(image,0,0);
 const startup=createDefaultTesseractWorker('eng');
 const worker=await raceWithAbort(startup,signal,'start chart tick OCR',()=>{void startup.then(w=>w.terminate()).catch(()=>undefined);});
 let terminated:Promise<void>|undefined;
 const terminate=()=>{terminated??=worker.terminate().catch(()=>undefined);return terminated;};
 const abort=()=>{void terminate();};signal.addEventListener('abort',abort,{once:true});
 const output:Label[]=[];
 async function read(x:number,y:number,width:number,height:number,scale:number,normalized=false){
  const border=18,canvas=document.createElement('canvas');canvas.width=width*scale+border*2;canvas.height=height*scale+border*2;
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Tick canvas unavailable.');
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.imageSmoothingQuality='high';
  if(normalized&&height>20){
   // PDF resampling can enlarge the original tiny glyphs into blocky strokes.
   // Try an independent normalized-glyph image, without replacing the native crop.
   const small=document.createElement('canvas');small.height=15;small.width=Math.max(1,Math.round(width*15/height));
   const sc=small.getContext('2d');if(!sc)throw Error('Tick normalization unavailable.');
   sc.imageSmoothingQuality='high';sc.drawImage(source,x,y,width,height,0,0,small.width,small.height);
   ctx.drawImage(small,0,0,small.width,small.height,border,border,width*scale,height*scale);
  }else ctx.drawImage(source,x,y,width,height,border,border,width*scale,height*scale);
  const bytes=await encode(canvas);signal.throwIfAborted();
  const result=await raceWithAbort(worker.recognize(bytes,{}, {blocks:true}),signal,'read chart label',abort);
  return result.data.text?.trim()??'';
 }
 try{
  signal.throwIfAborted();
  if(worker.setParameters)await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789.-+eE,'}),signal,'configure chart tick OCR',abort);
  for(const [mode,normalized] of [['7',false],['8',false],['7',true],['8',true]] as const){
   if(worker.setParameters)await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:mode,tessedit_char_whitelist:'0123456789.-+eE,'}),signal,'configure chart tick OCR',abort);
   for(const rect of rectangles){
    if(normalized&&rect.height<=20)continue;
    const text=await read(rect.x,rect.y,rect.width,rect.height,Math.max(1,Math.min(8,Math.ceil(75/rect.height))),normalized);
    if(parseTick(text)!==null&&!output.some(v=>v.text===text&&v.x===rect.labelX&&v.y===rect.labelY))output.push({text,x:rect.labelX,y:rect.labelY});
   }
  }
  if(horizontalScale){
   const w=pixels.width,h=pixels.height,ph=(plot.bottom-plot.top)*h;
   const x=Math.max(0,Math.floor(plot.left*w)),right=Math.min(w,Math.ceil(plot.right*w));
   const y=Math.max(0,Math.floor(plot.bottom*h+ph*.055)),bottom=Math.min(h,Math.ceil(plot.bottom*h+ph*.27));
   if(right-x>10&&bottom-y>5){
    if(worker.setParameters)await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:'6',tessedit_char_whitelist:''}),signal,'configure chart scale OCR',abort);
    const scale=Math.max(1,Math.min(6,Math.ceil(100/(bottom-y))));
    const text=await read(x,y,right-x,bottom-y,scale);
    const words=text.split(/\s+/);
    // A second, single-line crop excludes the lower axis title.
    const lineHeight=Math.max(6,Math.round(ph*.09)),lineY=Math.max(y,Math.round(plot.bottom*h+ph*.07));
    if(lineY+lineHeight<=h){
     if(worker.setParameters)await raceWithAbort(worker.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:''}),signal,'read chart scale line',abort);
     words.push(...(await read(x,lineY,right-x,lineHeight,Math.max(1,Math.min(8,Math.ceil(65/lineHeight))))).split(/\s+/));
    }
    for(const word of words)if(/^(thousands?|millions?|billions?)$/i.test(word))output.push({text:word,x:(x+right)/(2*w),y:Math.min(.999,plot.bottom+.06)});
   }
  }
  return output;
 }finally{signal.removeEventListener('abort',abort);await terminate();}
}
