import {HISTORY_POLICY} from '../historyPolicy';
import {createHistoryStateCheckpointPayload,projectHistoryCheckpointInput,type HistoryCheckpointInput,type HistoryStateCheckpointPayloadV2} from './stateCheckpoint';
import type {HistoryState} from '../types';

export type CheckpointWorkerResponse={result:HistoryStateCheckpointPayloadV2}|{error:string};

/** One independent job, no PDF/OCR worker ownership or transferred live
 * buffers. Infrastructure failure falls back to the canonical implementation.
 * Domain validation errors are never replaced with a partial checkpoint. */
export async function createHistoryCheckpointAsync(
  state:HistoryState,
  options:{signal?:AbortSignal;minObjects?:number;createWorker?:()=>Worker}={},
):Promise<HistoryStateCheckpointPayloadV2>{
  const input=projectHistoryCheckpointInput(state);
  const count=input.annotations.length+(input.writer?.elements.length??0)+(input.ocr?.corrections.length??0)+(input.ocr?.regions.length??0);
  const signal=options.signal;
  signal?.throwIfAborted();
  const fallback=()=>{signal?.throwIfAborted();return createHistoryStateCheckpointPayload(input);};
  if(count<(options.minObjects??HISTORY_POLICY.checkpointWorkerMinObjects)||(!options.createWorker&&typeof Worker==='undefined'))return fallback();
  let worker:Worker;
  try{worker=options.createWorker?.()??new Worker(new URL('./stateCheckpoint.worker.ts',import.meta.url),{type:'module'});}
  catch{return fallback();}
  return new Promise((resolve,reject)=>{
    let settled=false;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const finish=()=>{
      if(settled)return false;
      settled=true;if(timeout!==undefined)clearTimeout(timeout);worker.terminate();signal?.removeEventListener('abort',abort);return true;
    };
    const abort=()=>{if(finish())reject(signal?.reason??new DOMException('Aborted','AbortError'));};
    const recover=()=>{if(finish())try{resolve(fallback());}catch(cause){reject(cause);}};
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    worker.onmessage=(event:MessageEvent<CheckpointWorkerResponse>)=>{
      if(!finish())return;
      if('result' in event.data)resolve(event.data.result);
      else reject(new Error(event.data.error));
    };
    worker.onerror=recover;
    worker.onmessageerror=recover;
    timeout=setTimeout(recover,HISTORY_POLICY.checkpointWorkerTimeoutMs);
    try{worker.postMessage(input satisfies HistoryCheckpointInput);}
    catch{recover();}
  });
}
