import {HISTORY_POLICY} from '@/core/document-history/historyPolicy';
import {assertHistoryJournalManifest,type HistoryJournalManifest} from '@/core/document-history/journal/types';
import {splitHistoryManifest,joinHistoryManifest,type EncodedHistoryManifest,type StoredHistoryManifest,type StoredCheckpointPayload} from './incrementalCheckpointStorage';
import {snapshotHistoryCheckpoint,isImmutableHistoryCheckpoint,type HistoryStateCheckpointPayload} from '@/core/document-history/journal/stateCheckpoint';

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
    const finish=()=>{if(settled)return false;settled=true;if(timeout!==undefined)clearTimeout(timeout);worker.terminate();return true;};
    const recover=()=>{if(finish())try{resolve(fallback());}catch(cause){reject(cause);}};
    const timeout=setTimeout(recover,HISTORY_POLICY.checkpointWorkerTimeoutMs);
    worker.onmessage=(event:MessageEvent<ManifestCodecResponse>)=>{
      if(!finish())return;
      if('result' in event.data)resolve(event.data.result);
      else reject(new Error(event.data.error));
    };
    worker.onerror=recover;worker.onmessageerror=recover;
    try{worker.postMessage(request);}catch{recover();}
  });
}
const encoded=new WeakMap<HistoryStateCheckpointPayload,string>();
// Cache only exact content from validated storage reads, bounded by bytes.
const decoded=new Map<string,HistoryStateCheckpointPayload>();
let cachedChars=0;
const MAX_CACHED_CHARS=8*1024*1024;
function rememberPayload(json:string,payload:HistoryStateCheckpointPayload){
  encoded.set(payload,json);
  if(json.length>MAX_CACHED_CHARS||decoded.has(json))return;
  while(cachedChars+json.length>MAX_CACHED_CHARS&&decoded.size){
    const first=decoded.keys().next().value!;
    decoded.delete(first);cachedChars-=first.length;
  }
  decoded.set(json,payload);cachedChars+=json.length;
}
export async function encodeHistoryManifestAsync(manifest:HistoryJournalManifest):Promise<EncodedHistoryManifest>{
  assertHistoryJournalManifest(manifest);
  const cached=new Map<string,StoredCheckpointPayload>();
  const snapshots=new Map<string,HistoryStateCheckpointPayload>();
  const ids=new Set<string>();
  let count=0;
  const compact={...manifest,checkpoints:manifest.checkpoints.map(checkpoint=>{
    if(ids.has(checkpoint.checkpointId))throw new Error('Duplicate history checkpoint identity.');
    ids.add(checkpoint.checkpointId);
    const payload=checkpoint.statePayload;
    if(!payload)return {...checkpoint};
    const json=isImmutableHistoryCheckpoint(payload)?encoded.get(payload):undefined;
    if(json!==undefined){
      cached.set(checkpoint.checkpointId,{journalId:manifest.journalId,checkpointId:checkpoint.checkpointId,payloadJson:json});
      return {...checkpoint,statePayload:undefined};
    }
    const owned=snapshotHistoryCheckpoint(payload);
    snapshots.set(checkpoint.checkpointId,owned);
    count+=owned.annotations.length+owned.writer.elements.length;
    return {...checkpoint,statePayload:owned};
  })};
  // Only new payloads cross the worker boundary. Capture mutable metadata
  // synchronously and keep immutable retained content out of the clone.
  const result=await execute({kind:'encode',manifest:structuredClone(compact)},count>=HISTORY_POLICY.checkpointWorkerMinObjects) as EncodedHistoryManifest;
  for(const record of result.payloads){
    const payload=snapshots.get(record.checkpointId);
    if(payload&&record.payloadJson!==undefined)rememberPayload(record.payloadJson,payload);
    cached.set(record.checkpointId,record);
  }
  const payloads=[...ids].flatMap(id=>{const record=cached.get(id);return record?[record]:[];});
  return {header:{...result.header,payloadCheckpointIds:payloads.map(p=>p.checkpointId)},payloads};
}
export async function decodeHistoryManifestAsync(header:StoredHistoryManifest,payloads:StoredCheckpointPayload[]):Promise<HistoryJournalManifest>{
  // Validate the original index before projecting cached payloads out.
  const index=header.payloadCheckpointIds;
  if(index!==undefined&&(!Array.isArray(index)||new Set(index).size!==index.length))throw new Error('Invalid history checkpoint index.');
  const known=new Map<string,HistoryStateCheckpointPayload>();
  const records=new Map(payloads.filter(p=>p.journalId===header.journalId).map(p=>[p.checkpointId,p]));
  for(const id of index??[]){
    const json=records.get(id)?.payloadJson;
    const value=json===undefined?undefined:decoded.get(json);
    if(value)known.set(id,value);
  }
  const checkpointIds=new Set(header.checkpoints.map(c=>c.checkpointId));
  const indexedIds=new Set(index??[]);
  for(const id of known.keys())if(!checkpointIds.has(id))throw new Error('History checkpoint index references unknown checkpoints.');
  const remaining=payloads.filter(p=>p.journalId!==header.journalId||!known.has(p.checkpointId));
  const projected=index===undefined?header:{...header,payloadCheckpointIds:index.filter(id=>!known.has(id))};
  let chars=0;
  for(const record of remaining)chars+=record.payloadJson?.length??0;
  const result=await execute({kind:'decode',header:projected,payloads:remaining},chars>=HISTORY_POLICY.manifestCodecWorkerMinChars) as HistoryJournalManifest;
  for(const checkpoint of result.checkpoints){
    const id=checkpoint.checkpointId;
    const payload=known.get(id)??checkpoint.statePayload;
    if(!payload)continue;
    checkpoint.statePayload=snapshotHistoryCheckpoint(payload);
    const json=records.get(id)?.payloadJson;
    if(json!==undefined&&indexedIds.has(id))rememberPayload(json,checkpoint.statePayload);
  }
  assertHistoryJournalManifest(result);
  return result;
}
