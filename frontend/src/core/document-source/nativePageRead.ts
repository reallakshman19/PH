import {raceWithAbort,throwIfAborted} from '../cancellation/operationCancellation';

/** Share only simultaneous reads of the same immutable PDF.js page proxy
 * and the same extraction options. Settled promises are released immediately.
 * Cancellation belongs to each consumer, not to the shared PDF.js read. */
const reads=new WeakMap<object,Map<string,Promise<unknown>>>();
export function readNativePageResource<T>(page:object,key:string,read:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  throwIfAborted(signal,'read native PDF page '+key);
  let pending=reads.get(page);
  if(!pending){pending=new Map();reads.set(page,pending);}
  let job=pending.get(key) as Promise<T>|undefined;
  if(!job){
    const bucket=pending;
    // Start immediately, preserving the existing renderer text-read contract.
    try { job=Promise.resolve(read()); } catch(cause) { job=Promise.reject(cause); }
    bucket.set(key,job);
    const release=()=>{if(bucket.get(key)===job)bucket.delete(key);};
    void job.then(release,release);
  }
  return raceWithAbort(job,signal,'read native PDF page '+key);
}
