import type {PdfAnnotation} from '@/core/annotations/types';
import type {HistoryJournalManifest} from '@/core/document-history/journal/types';
import {computeFileHash} from '@/core/document/fileHash';
import {loadNativeClipboardSource,retainNativeClipboardSource} from './nativeClipboardSource';

export function nativeResourceIds(annotations:readonly PdfAnnotation[]):Set<string>{
  const ids=new Set<string>();
  for(const annotation of annotations){
    const id=annotation.data?.nativeCopySource?.assetId;
    if(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id))ids.add(id);
  }
  return ids;
}
export function journalNativeResourceIds(manifest:HistoryJournalManifest):Set<string>{
  const ids=new Set<string>();
  for(const checkpoint of manifest.checkpoints){
    if(checkpoint.statePayload)for(const id of nativeResourceIds(checkpoint.statePayload.annotations))ids.add(id);
  }
  return ids;
}
export interface NativeResourceBackup {assetId:string;encoding:'base64';bytes:string}
function encode(bytes:Uint8Array):string{
  const parts:string[]=[];
  // Each chunk is a multiple of three bytes, so only the last has padding.
  for(let offset=0;offset<bytes.length;offset+=24576)parts.push(btoa(String.fromCharCode(...bytes.subarray(offset,offset+24576))));
  return parts.join('');
}
export async function exportNativeResources(ids:Iterable<string>,load=loadNativeClipboardSource):Promise<{
  records:NativeResourceBackup[];warnings:string[];
}>{
  const records:NativeResourceBackup[]=[];
  const warnings:string[]=[];
  for(const assetId of new Set(ids)){
    try{
      const bytes=await load(assetId);
      if(await computeFileHash(bytes)!==assetId)throw new Error('Content hash differs from reference.');
      records.push({assetId,encoding:'base64',bytes:encode(bytes)});
    }catch(cause){warnings.push(assetId+': '+String(cause));}
  }
  return {records,warnings};
}
const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
/** Restore only exact immutable backing already referenced by this document.
 * A recovery file never creates a native edit or deletion authorization. */
export async function restoreNativeResources(payload:unknown,expected:ReadonlySet<string>,
  retain=retainNativeClipboardSource):Promise<{restored:number;sessionOnly:number;warnings:string[]}>{
  let restored=0,sessionOnly=0;
  const warnings:string[]=[];
  if(!isRecord(payload)||!Array.isArray(payload.records))return {restored,sessionOnly,warnings};
  const seen=new Set<string>();
  for(const value of payload.records){
    if(!isRecord(value)||typeof value.assetId!=='string'||!expected.has(value.assetId)||seen.has(value.assetId))continue;
    const assetId=value.assetId;
    try{
      if(value.encoding!=='base64'||typeof value.bytes!=='string')throw new Error('Invalid capsule encoding.');
      const decoded=atob(value.bytes);
      const bytes=Uint8Array.from(decoded,char=>char.charCodeAt(0));
      if(await computeFileHash(bytes)!==assetId)throw new Error('Capsule hash mismatch.');
      const result=await retain(bytes);
      if(result.assetId!==assetId)throw new Error('Capsule identity changed.');
      restored++;if(!result.persistent)sessionOnly++;
      seen.add(assetId);
    }catch(cause){warnings.push(assetId+': '+String(cause));}
  }
  return {restored,sessionOnly,warnings};
}
