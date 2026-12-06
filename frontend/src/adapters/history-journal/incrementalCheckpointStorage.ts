import {assertHistoryJournalManifest,type HistoryJournalManifest} from '@/core/document-history/journal/types';
import type {HistoryStateCheckpointPayload} from '@/core/document-history/journal/stateCheckpoint';

export type StoredHistoryManifest=HistoryJournalManifest&{payloadCheckpointIds?:string[]};
export interface StoredCheckpointPayload{
  journalId:string;checkpointId:string;
  /** Earlier incremental records stored structured objects; accept both. */
  payload?:HistoryStateCheckpointPayload;
  payloadJson?:string;
}

/** Keep the public journal schema and recovery format unchanged. Only the
 * IndexedDB representation separates the bulky checkpoint payloads. */
export function splitHistoryManifest(manifest:HistoryJournalManifest):{
  header:StoredHistoryManifest;payloads:StoredCheckpointPayload[];
}{
  assertHistoryJournalManifest(manifest);
  // JSON is the established durable schema. Normalize the compact metadata
  // and encode each payload once outside the IndexedDB write transaction.
  const payloads:StoredCheckpointPayload[]=[];
  const ids=new Set<string>();
  const checkpoints=manifest.checkpoints.map(checkpoint=>{
    if(ids.has(checkpoint.checkpointId))throw new Error('Duplicate history checkpoint identity.');
    ids.add(checkpoint.checkpointId);
    if(!checkpoint.statePayload)return {...checkpoint};
    payloads.push({journalId:manifest.journalId,checkpointId:checkpoint.checkpointId,payloadJson:JSON.stringify(checkpoint.statePayload)});
    return {...checkpoint,statePayload:undefined};
  });
  const header=JSON.parse(JSON.stringify({...manifest,checkpoints,payloadCheckpointIds:payloads.map(p=>p.checkpointId)})) as StoredHistoryManifest;
  return {header,payloads};
}

export function joinHistoryManifest(header:StoredHistoryManifest,payloads:readonly StoredCheckpointPayload[]):HistoryJournalManifest{
  // Version-1 inline records remain readable and migrate on the next save.
  if(header.payloadCheckpointIds===undefined){assertHistoryJournalManifest(header);return header;}
  const {payloadCheckpointIds,...manifest}=header;
  if(!Array.isArray(payloadCheckpointIds)||new Set(payloadCheckpointIds).size!==payloadCheckpointIds.length)
    throw new Error('Invalid history checkpoint index.');
  const wanted=new Set(payloadCheckpointIds);
  const records=new Map(payloads.filter(p=>p.journalId===header.journalId).map(p=>[p.checkpointId,p]));
  const checkpoints=manifest.checkpoints.map(checkpoint=>{
    if(!wanted.has(checkpoint.checkpointId))return checkpoint;
    const record=records.get(checkpoint.checkpointId);
    const payload=record?.payloadJson!==undefined?JSON.parse(record.payloadJson) as HistoryStateCheckpointPayload:record?.payload;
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
    put:next.filter(p=>{const old=existing.get(p.checkpointId);return !old||old.payloadJson===undefined||old.payloadJson!==p.payloadJson;}),
    remove:previous.filter(p=>!retained.has(p.checkpointId)).map(p=>[p.journalId,p.checkpointId] as [string,string]),
  };
}

export type EncodedHistoryManifest=ReturnType<typeof splitHistoryManifest>;
/** Compare compact records without reconstructing or validating a whole
 * manifest inside the IDB transaction. Legacy inline records retain the
 * original exact logical-manifest comparison. */
export function matchesStoredHistoryManifest(header:StoredHistoryManifest|undefined,records:readonly StoredCheckpointPayload[],
  expected:EncodedHistoryManifest|null):boolean{
  if(!header||!expected)return !header&&!expected;
  if(header.payloadCheckpointIds===undefined)return JSON.stringify(header)===JSON.stringify(joinHistoryManifest(expected.header,expected.payloads));
  if(JSON.stringify(header)!==JSON.stringify(expected.header))return false;
  const actual=new Map(records.map(record=>[record.checkpointId,record]));
  return expected.payloads.every(record=>{
    const saved=actual.get(record.checkpointId);
    return Boolean(saved&&(saved.payloadJson??JSON.stringify(saved.payload))===record.payloadJson);
  });
}
