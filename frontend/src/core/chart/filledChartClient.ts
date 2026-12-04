import type { Pixels,Plot } from './rasterChart';
import type { Point } from './manualChart';
import type { VectorCurve } from './vectorChart';
import type { PieSlice } from './filledChart';
export function runFilled(pixels:Pixels,kind:'area'|'pie',signal:AbortSignal,options:{plot?:Plot;baseline?:number;center?:Point;edge?:Point}):Promise<{curves?:VectorCurve[];slices?:PieSlice[];unassigned?:number}>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new DOMException('Cancelled','AbortError'));return;}
  const worker=new Worker(new URL('./filledChartWorker.ts',import.meta.url),{type:'module'});
  const finish=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
  const abort=()=>{finish();reject(new DOMException('Cancelled','AbortError'));};
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=(e:MessageEvent<{curves?:VectorCurve[];slices?:PieSlice[];unassigned?:number;error?:string}>)=>{finish();if(e.data.error)reject(new Error(e.data.error));else resolve(e.data);};
  worker.onerror=e=>{finish();reject(new Error(e.message||'Filled chart worker failed.'));};
  worker.postMessage({pixels,kind,...options});
 });
}
