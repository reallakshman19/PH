import {decodeArchive,encodeArchive,makeArchive,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import type {EditSession} from './editing';
const DB='pdf-hub-engineering-v3',STORE='projects';
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
async function access<T>(mode:IDBTransactionMode,fn:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  const db=await open();
  try{return await new Promise<T>((resolve,reject)=>{
    const tx=db.transaction(STORE,mode),req=fn(tx.objectStore(STORE));
    tx.oncomplete=()=>resolve(req.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('V3 storage transaction aborted.'));
  });}finally{db.close();}
}
export async function loadProject(documentId:string):Promise<EngineeringProjectArchive|undefined>{
  const raw=await access('readonly',s=>s.get(documentId));
  return typeof raw==='string'?decodeArchive(raw).archive:undefined;
}
/** Serialized per-document writes prevent older autosaves from replacing later edits. */
const pending=new Map<string,Promise<void>>();
export function persistProject(documentId:string,regions:ReadonlyMap<string,EditSession>):Promise<void>{
  const snapshot=makeArchive(documentId,regions);
  const prior=pending.get(documentId)??Promise.resolve();
  const task=prior.catch(()=>{}).then(async()=>{
    const db=await open();
    try{await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(STORE,'readwrite'),store=tx.objectStore(STORE),read=store.get(documentId);
      read.onsuccess=()=>{
        const map=new Map(snapshot.regions.map(r=>[r.key,r]));
        try{
          const previous=typeof read.result==='string'?decodeArchive(read.result).archive:undefined;
          for(const r of previous?.regions??[])if(!map.has(r.key))map.set(r.key,r);
        }catch{/* A damaged old copy must not prevent saving the current project. */}
        store.put(encodeArchive({...snapshot,regions:[...map.values()]}),documentId);
      };
      tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('Local save interrupted.'));
    });}finally{db.close();}
  });
  pending.set(documentId,task);
  void task.finally(()=>{if(pending.get(documentId)===task)pending.delete(documentId);}).catch(()=>{});
  return task;
}
export function restoreSessions(archive:EngineeringProjectArchive,target:Map<string,EditSession>,replace=false){
  for(const r of archive.regions)if(replace||!target.has(r.key))target.set(r.key,sessionDocument(r.document));
}
