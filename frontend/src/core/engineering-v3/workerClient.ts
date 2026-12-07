import type {AcquiredRegion,RegionProfile,RegionResult} from './contracts';
import type {ReconstructionRequest,ReconstructionResponse} from './worker';
import {workflowWorkerScheduler} from '@/core/execution/workflowWorkerScheduler';

type Factory=()=>Worker;
type Recovery=(request:ReconstructionRequest)=>Promise<RegionResult>;
type IdleWorker={worker:Worker;timer:ReturnType<typeof setTimeout>};

/** A worker is leased to exactly one reconstruction at a time. The shared
 * scheduler bounds active work; idle leases are bounded separately and expire.
 * An aborted or broken worker is never handed to another region. */
export class ReconstructionWorkerPool{
  private idle:IdleWorker[]=[];
  private readonly factory:Factory;
  private readonly recover:Recovery;
  private readonly idleMs:number;
  private readonly maxIdle:number;
  constructor(factory:Factory,recover:Recovery,idleMs=10_000,maxIdle=2){
    this.factory=factory;this.recover=recover;this.idleMs=idleMs;this.maxIdle=maxIdle;
  }
  private discard(worker:Worker){
    worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;
    worker.terminate();
  }
  private acquire():Worker{
    const lease=this.idle.pop();
    if(!lease)return this.factory();
    clearTimeout(lease.timer);
    lease.worker.onerror=null;lease.worker.onmessageerror=null;
    return lease.worker;
  }
  private release(worker:Worker){
    worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;
    if(this.idle.length>=this.maxIdle){this.discard(worker);return;}
    const retire=()=>{
      const index=this.idle.findIndex(entry=>entry.worker===worker);
      if(index<0)return;
      const [entry]=this.idle.splice(index,1);
      clearTimeout(entry.timer);this.discard(worker);
    };
    const timer=setTimeout(retire,this.idleMs);
    this.idle.push({worker,timer});
    worker.onerror=retire;worker.onmessageerror=retire;
  }
  async run(request:ReconstructionRequest,signal?:AbortSignal):Promise<RegionResult>{
    signal?.throwIfAborted();
    const recovery=async()=>{
      signal?.throwIfAborted();
      const result=await this.recover(request);
      signal?.throwIfAborted();
      return result;
    };
    let worker:Worker;
    try{worker=this.acquire();}catch{return recovery();}
    return new Promise<RegionResult>((resolve,reject)=>{
      let settled=false;
      const finish=(reuse:boolean)=>{
        if(settled)return false;
        settled=true;signal?.removeEventListener('abort',abort);
        if(reuse)this.release(worker);else this.discard(worker);
        return true;
      };
      const abort=()=>{if(finish(false))reject(signal?.reason??new DOMException('Aborted','AbortError'));};
      const broken=()=>{if(finish(false))void recovery().then(resolve,reject);};
      worker.onmessage=(event:MessageEvent<ReconstructionResponse>)=>{
        if(signal?.aborted){abort();return;}
        if(!finish(true))return;
        if('result' in event.data)resolve(event.data.result);else reject(Error(event.data.error));
      };
      worker.onerror=broken;worker.onmessageerror=broken;
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted){abort();return;}
      try{worker.postMessage(request);}
      catch(error){if(finish(false))reject(error);}
    });
  }
}
const pool=new ReconstructionWorkerPool(
  ()=>new Worker(new URL('./worker.ts',import.meta.url),{type:'module'}),
  async ({acquired,profile})=>{
    const {reconstructRegion}=await import('./reconstruct');
    return reconstructRegion(acquired,profile);
  },
);
/** Lazy workers share the workflow CPU budget. Recovery retains the existing
 * real reconstruction implementation when the browser denies workers. */
export function reconstructInWorker(acquired:AcquiredRegion,profile:RegionProfile,signal?:AbortSignal):Promise<RegionResult>{
  return workflowWorkerScheduler.run('Canvas V3 reconstruction',signal,()=>pool.run({acquired,profile},signal));
}
