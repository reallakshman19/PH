import type { Pixels,Plot,RGB } from './rasterChart';
import type { DiscreteMark } from './discreteChart';
export type DiscreteResult={groups:{color:RGB;marks:DiscreteMark[]}[];plot:Plot};
export function runDiscrete(pixels:Pixels,kind:'scatter'|'bar'|'stacked',signal:AbortSignal,plot?:Plot,color?:RGB,baseline?:number):Promise<DiscreteResult>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new DOMException('Cancelled','AbortError'));return;}
  const worker=new Worker(new URL('./discreteChartWorker.ts',import.meta.url),{type:'module'});
  const finish=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
  const abort=()=>{finish();reject(new DOMException('Cancelled','AbortError'));};
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=(e:MessageEvent<DiscreteResult&{error?:string}>)=>{finish();if(e.data.error)reject(new Error(e.data.error));else resolve(e.data);};
  worker.onerror=e=>{finish();reject(new Error(e.message||'Chart marker worker failed.'));};
  worker.postMessage({pixels,kind,plot,color,baseline});
 });
}
