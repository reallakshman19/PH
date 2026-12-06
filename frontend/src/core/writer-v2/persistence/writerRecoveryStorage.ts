import type {WriterAssetRecordV2,WriterDocumentRecordV2} from './indexedDbWriterStore';
import { readLocalRecoveryInventory,type LocalRecoveryInventory } from '@/core/document/localRecoveryInventory';

export interface WriterRecoverySnapshot {
  version:1;
  documentFingerprint:string;
  baselineKnown:boolean;
  baseline:WriterDocumentRecordV2|null;
  record:WriterDocumentRecordV2;
  assets:WriterAssetRecordV2[];
}

export interface WriterRecoveryStorage {
  read(key:string):Promise<WriterRecoverySnapshot|null>;
  retain(snapshot:WriterRecoverySnapshot):Promise<void>;
  clearIfCurrent(snapshot:WriterRecoverySnapshot):Promise<void>;
  list?(key:string):Promise<LocalRecoveryInventory<WriterRecoverySnapshot>>;
  archive?(snapshot:WriterRecoverySnapshot):Promise<string>;
}

const name=(key:string)=>encodeURIComponent(key)+'.json';
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const queues=new Map<string,Promise<unknown>>();
function validate(value:WriterRecoverySnapshot,key:string):void{
  const validRecord=(r:WriterDocumentRecordV2)=>r&&r.schemaVersion===2&&r.documentFingerprint===key
    &&Number.isFinite(Date.parse(r.updatedAt))&&Array.isArray(r.elements)&&r.elements.every(e=>e.documentFingerprint===key);
  if(value?.version!==1||value.documentFingerprint!==key||typeof value.baselineKnown!=='boolean'
    ||!validRecord(value.record)||(value.baseline!==null&&!validRecord(value.baseline))
    ||!Array.isArray(value.assets)||value.assets.some(a=>a.documentFingerprint!==key||a.kind!=='image'||typeof a.id!=='string'
      ||typeof a.dataUrl!=='string'||!a.dataUrl.startsWith('data:image/'))){
    throw new Error('Writer recovery snapshot is invalid or belongs to another document.');
  }
}

async function folder(create:boolean){
  if(!globalThis.navigator?.storage?.getDirectory)throw new Error('Independent Writer storage unavailable.');
  return (await navigator.storage.getDirectory()).getDirectoryHandle('docplane-writer-recovery',{create});
}
async function read(key:string):Promise<WriterRecoverySnapshot|null>{
  if(!globalThis.navigator?.storage?.getDirectory)return null;
  try{
    const dir=await folder(false);
    const file=await (await dir.getFileHandle(name(key))).getFile();
    if(!file.size)return null;
    const value=JSON.parse(await file.text()) as WriterRecoverySnapshot;
    validate(value,key);return value;
  }catch(cause){if(cause instanceof DOMException&&cause.name==='NotFoundError')return null;throw cause;}
}
async function serialized<T>(key:string,operation:()=>Promise<T>):Promise<T>{
  const old=queues.get(key)??Promise.resolve();
  const job=old.catch(()=>undefined).then(()=>{
    const locks=globalThis.navigator?.locks;
    return locks?locks.request('docplane-writer-recovery:'+key,operation):operation();
  });
  queues.set(key,job);
  try{return await job;}finally{if(queues.get(key)===job)queues.delete(key);}
}
async function write(dir:FileSystemDirectoryHandle,fileName:string,value:WriterRecoverySnapshot){
  const stream=await (await dir.getFileHandle(fileName,{create:true})).createWritable();
  try{await stream.write(JSON.stringify(value));await stream.close();}
  catch(cause){try{await stream.abort();}catch{/* preserve committed file */}throw cause;}
}

export const writerRecoveryStorage:WriterRecoveryStorage={
  read:key=>serialized(key,()=>read(key)),
  list:key=>serialized(key,async()=>{
    if(!globalThis.navigator?.storage?.getDirectory)return {records:[],warnings:[]};
    let dir:FileSystemDirectoryHandle;
    try{dir=await folder(false);}catch(cause){
      if(cause instanceof DOMException&&cause.name==='NotFoundError')return {records:[],warnings:[]};
      throw cause;
    }
    return readLocalRecoveryInventory(dir,n=>n===name(key)||n.startsWith(name(key)+'.disputed-'),raw=>{
      const value=JSON.parse(raw) as WriterRecoverySnapshot;
      validate(value,key);return value;
    });
  }),
  archive:snapshot=>{
    const key=snapshot.documentFingerprint;
    validate(snapshot,key);
    const captured=structuredClone(snapshot);
    return serialized(key,async()=>{
      const fileName=name(key)+'.disputed-'+crypto.randomUUID();
      await write(await folder(true),fileName,captured);
      return fileName;
    });
  },
  retain:snapshot=>{
    const key=snapshot.documentFingerprint;
    validate(snapshot,key);
    const captured=structuredClone(snapshot);
    return serialized(key,async()=>{
      const old=await read(key);
      const dir=await folder(true);
      if(old&&equal(old,captured))return;
      // An independent tab or failed save can retain a different version.
      // Preserve the older claim before replacing the working recovery slot.
      if(old)await write(dir,name(key)+'.disputed-'+crypto.randomUUID(),old);
      await write(dir,name(key),captured);
    });
  },
  clearIfCurrent:snapshot=>serialized(snapshot.documentFingerprint,async()=>{
    const old=await read(snapshot.documentFingerprint);
    if(old&&equal(old,snapshot))await (await folder(false)).removeEntry(name(snapshot.documentFingerprint));
  }),
};
