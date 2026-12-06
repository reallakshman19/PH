import {assertHistoryJournalManifest,type HistoryJournalManifest} from '@/core/document-history/journal/types';
import type {HistoryStateCheckpointPayload} from '@/core/document-history/journal/stateCheckpoint';

export type StoredHistoryManifest=HistoryJournalManifest&{payloadCheckpointIds?:string[]};
export interface StoredCheckpointPayload{
  journalId:string;checkpointId:string;payload:HistoryStateCheckpointPayload;
}

/** Keep the public journal schema and recovery format unchanged. Only the
 * IndexedDB representation separates the bulky checkpoint payloads. */
export function splitHistoryManifest(manifest:HistoryJournalManifest):{
  header:StoredHistoryManifest;payloads:StoredCheckpointPayload[];
}{
  assertHistoryJournalManifest(manifest);
  const payloads:StoredCheckpointPayload[]=[];
  const ids=new Set<string>();
  const checkpoints=manifest.checkpoints.map(checkpoint=>{
    if(ids.has(checkpoint.checkpointId))throw new Error('Duplicate history checkpoint identity.');
    ids.add(checkpoint.checkpointId);
    if(!checkpoint.statePayload)return {...checkpoint};
    payloads.push({journalId:manifest.journalId,checkpointId:checkpoint.checkpointId,payload:checkpoint.statePayload});
    return {...checkpoint,statePayload:undefined};
  });
  return {header:{...manifest,checkpoints,payloadCheckpointIds:payloads.map(p=>p.checkpointId)},payloads};
}

export function joinHistoryManifest(header:StoredHistoryManifest,payloads:readonly StoredCheckpointPayload[]):HistoryJournalManifest{
  // Version-1 inline records remain readable and migrate on the next save.
  if(header.payloadCheckpointIds===undefined){assertHistoryJournalManifest(header);return header;}
  const {payloadCheckpointIds,...manifest}=header;
  if(!Array.isArray(payloadCheckpointIds)||new Set(payloadCheckpointIds).size!==payloadCheckpointIds.length)
    throw new Error('Invalid history checkpoint index.');
  const wanted=new Set(payloadCheckpointIds);
  const records=new Map(payloads.filter(p=>p.journalId===header.journalId).map(p=>[p.checkpointId,p.payload]));
  const checkpoints=manifest.checkpoints.map(checkpoint=>{
    if(!wanted.has(checkpoint.checkpointId))return checkpoint;
    const payload=records.get(checkpoint.checkpointId);
    if(!payload)throw new Error('Missing history checkpoint payload: '+checkpoint.checkpointId);
    wanted.delete(checkpoint.checkpointId);
    return {...checkpoint,statePayload:payload};
  });
  if(wanted.size)throw new Error('History checkpoint index references unknown checkpoints.');
  const result={...manifest,checkpoints};
  assertHistoryJournalManifest(result);
  return result;
}

export function planCheckpointPayloadWrites(previous:readonly StoredCheckpointPayload[],next:readonly StoredCheckpointPayload[]){
  const existing=new Map(previous.map(p=>[p.checkpointId,p]));
  const retained=new Set(next.map(p=>p.checkpointId));
  return {
    put:next.filter(p=>{const old=existing.get(p.checkpointId);return !old||JSON.stringify(old.payload)!==JSON.stringify(p.payload);}),
    remove:previous.filter(p=>!retained.has(p.checkpointId)).map(p=>[p.journalId,p.checkpointId] as [string,string]),
  };
}
