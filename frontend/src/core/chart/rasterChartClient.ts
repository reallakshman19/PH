import type { RasterizedPdfPage } from '../ocr/pdfPageRasterizer';
import type { Pixels, Plot, RGB } from './rasterChart';
import type { VectorCurve } from './vectorChart';
export async function chartPixels(crop:RasterizedPdfPage):Promise<Pixels>{
 const bitmap=await createImageBitmap(new Blob([Uint8Array.from(crop.imageBytes)],{type:'image/png'}));
 try{
  const scale=Math.min(1,1800/Math.max(bitmap.width,bitmap.height)),width=Math.max(1,Math.round(bitmap.width*scale)),height=Math.max(1,Math.round(bitmap.height*scale));
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw new Error('Canvas unavailable.');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(bitmap,0,0,width,height);
  return {width,height,data:ctx.getImageData(0,0,width,height).data};
 }finally{bitmap.close();}
}
export function runRasterChart(pixels:Pixels,signal:AbortSignal,plot?:Plot,color?:RGB,axesOnly=false,bridgeGaps=false,straight=false):Promise<{plot:Plot|null;curves:VectorCurve[]}>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new DOMException('Cancelled','AbortError'));return;}
  const worker=new Worker(new URL('./rasterChartWorker.ts',import.meta.url),{type:'module'});
  const finish=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
  const abort=()=>{finish();reject(new DOMException('Cancelled','AbortError'));};
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=(e:MessageEvent<{plot:Plot|null;curves:VectorCurve[];error?:string}>)=>{finish();if(e.data.error)reject(new Error(e.data.error));else resolve(e.data);};
  worker.onerror=e=>{finish();reject(new Error(e.message||'Raster worker failed.'));};
  worker.postMessage({pixels,plot,color,axesOnly,bridgeGaps,straight});
 });
}
