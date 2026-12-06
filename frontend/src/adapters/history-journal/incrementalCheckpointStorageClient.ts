import {HISTORY_POLICY} from '@/core/document-history/historyPolicy';
import {assertHistoryJournalManifest,type HistoryJournalManifest} from '@/core/document-history/journal/types';
import {splitHistoryManifest,joinHistoryManifest,type EncodedHistoryManifest,type StoredHistoryManifest,type StoredCheckpointPayload} from './incrementalCheckpointStorage';

export type ManifestCodecRequest={kind:'encode';manifest:HistoryJournalManifest}|{kind:'decode';header:StoredHistoryManifest;payloads:StoredCheckpointPayload[]};
export type ManifestCodecResult=EncodedHistoryManifest|HistoryJournalManifest;
export type ManifestCodecResponse={result:ManifestCodecResult}|{error:string};
export function runManifestCodec(request:ManifestCodecRequest):ManifestCodecResult{
  return request.kind==='encode'?splitHistoryManifest(request.manifest):joinHistoryManifest(request.header,request.payloads);
}
async function execute(request:ManifestCodecRequest,substantial:boolean):Promise<ManifestCodecResult>{
  const fallback=()=>runManifestCodec(request);
  if(!substantial||typeof Worker==='undefined')return fallback();
  let worker:Worker;
  try{worker=new Worker(new URL('./incrementalCheckpointStorage.worker.ts',import.meta.url),{type:'module'});}
  catch{return fallback();}
  return new Promise((resolve,reject)=>{
    let settled=false;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const finish=()=>{if(settled)return false;settled=true;if(timeout!==undefined)clearTimeout(timeout);worker.terminate();return true;};
    const recover=()=>{if(finish())try{resolve(fallback());}catch(cause){reject(cause);}};
    worker.onmessage=(event:MessageEvent<ManifestCodecResponse>)=>{
      if(!finish())return;
      if('result' in event.data)resolve(event.data.result);
      else reject(new Error(event.data.error));
    };
    worker.onerror=recover;worker.onmessageerror=recover;
    timeout=setTimeout(recover,HISTORY_POLICY.checkpointWorkerTimeoutMs);
    try{worker.postMessage(request);}catch{recover();}
  });
}
export async function encodeHistoryManifestAsync(manifest:HistoryJournalManifest):Promise<EncodedHistoryManifest>{
  // Preserve strict checkpoint shape validation before structured-clone can
  // normalize prototypes or strip symbols. Capture the invocation's state.
  assertHistoryJournalManifest(manifest);
  const snapshot=structuredClone(manifest);
  let count=0;
  for(const checkpoint of snapshot.checkpoints){
    count+=(checkpoint.statePayload?.annotations.length??0)+(checkpoint.statePayload?.writer.elements.length??0);
  }
  return execute({kind:'encode',manifest:snapshot},count>=HISTORY_POLICY.checkpointWorkerMinObjects) as Promise<EncodedHistoryManifest>;
}
export async function decodeHistoryManifestAsync(header:StoredHistoryManifest,payloads:StoredCheckpointPayload[]):Promise<HistoryJournalManifest>{
  let chars=0;
  for(const record of payloads)chars+=record.payloadJson?.length??0;
  return execute({kind:'decode',header,payloads},chars>=HISTORY_POLICY.manifestCodecWorkerMinChars) as Promise<HistoryJournalManifest>;
}
