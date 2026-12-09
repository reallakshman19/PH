import { getNativeExecutionSettings } from './nativeEvidenceExecution';
/** Shared worker transport/lifetime. The scheduler supplies the job signal;
 * this transport releases the worker when the last subscriber leaves. */
export function runNativeEvidenceWorker<I,O>(
 create:()=>Worker,input:I,signal:AbortSignal,local:()=>O|Promise<O>,
):Promise<O>{
 signal.throwIfAborted();
 if(typeof Worker==='undefined')return Promise.resolve().then(local);
 return new Promise((resolve,reject)=>{
  const worker=create();
  let finished=false;
  const finish=(fn:()=>void)=>{if(finished)return;finished=true;clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();fn();};
  const abort=()=>finish(()=>reject(signal.reason));
  const timer=setTimeout(()=>finish(()=>reject(new Error('Native evidence worker timed out; existing fallback remains available.'))),getNativeExecutionSettings().timeoutMs);
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=({data}:MessageEvent<{value?:O;error?:string}>)=>finish(()=>data.error===undefined&&data.value!==undefined?resolve(data.value):reject(new Error(data.error??'Native evidence worker returned no value.')));
  worker.onerror=event=>finish(()=>reject(new Error(event.message||'Native evidence worker failed.')));
  worker.onmessageerror=()=>finish(()=>reject(new Error('Native evidence worker response could not be decoded.')));
  try{worker.postMessage(input);}catch(error){finish(()=>reject(error));}
 });
}
