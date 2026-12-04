import {reconstructRegion} from './reconstruct';
import type {AcquiredRegion,RegionProfile,RegionResult} from './contracts';
import type {ReconstructionRequest,ReconstructionResponse} from './worker';
/** Each job has a private worker. Cancellation does not touch PDF/OCR workers. */
export async function reconstructInWorker(acquired:AcquiredRegion,profile:RegionProfile,signal?:AbortSignal):Promise<RegionResult>{
  signal?.throwIfAborted();
  if(typeof Worker==='undefined')return reconstructRegion(acquired,profile);
  let worker:Worker;
  try{worker=new Worker(new URL('./worker.ts',import.meta.url),{type:'module'});}
  catch{return reconstructRegion(acquired,profile);}
  return new Promise((resolve,reject)=>{
    const finish=()=>{worker.terminate();signal?.removeEventListener('abort',abort);};
    const abort=()=>{finish();reject(signal?.reason??new DOMException('Aborted','AbortError'));};
    signal?.addEventListener('abort',abort,{once:true});
    worker.onmessage=(event:MessageEvent<ReconstructionResponse>)=>{
      finish();if('result' in event.data)resolve(event.data.result);else reject(Error(event.data.error));
    };
    worker.onerror=()=>{finish();try{signal?.throwIfAborted();resolve(reconstructRegion(acquired,profile));}catch(e){reject(e);}};
    try{const request:ReconstructionRequest={acquired,profile};worker.postMessage(request);}
    catch(e){finish();reject(e);}
  });
}
