import {decodeArchive,encodeArchive,makeArchive,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import type {EditDocument,EditSession} from './editing';
const DB='pdf-hub-engineering-v3',LEGACY='projects',REGIONS='revision-regions',BY_DOCUMENT='by-document';
type RegionRow={documentId:string;key:string;encoded:string};
type Region=EngineeringProjectArchive['regions'][number];
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,2);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains(LEGACY))db.createObjectStore(LEGACY);
      if(!db.objectStoreNames.contains(REGIONS)){
        const rows=db.createObjectStore(REGIONS,{keyPath:['documentId','key']});
        rows.createIndex(BY_DOCUMENT,'documentId');
      }
    };
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>db.close();resolve(db);};
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error('Canvas V3 storage upgrade is waiting for another open tab.'));
  });
}
/** Object identity is only used to avoid rewriting an unchanged immutable
 * snapshot. Weak keys do not retain inactive engineering models. */
const persisted=new WeakMap<EditDocument,Set<string>>();
const scope=(docId:string,key:string)=>JSON.stringify([docId,key]);
function markPersisted(docId:string,row:Region){
  let keys=persisted.get(row.document);
  if(!keys){keys=new Set();persisted.set(row.document,keys);}
  keys.add(scope(docId,row.key));
}
export function isEngineeringRegionPersisted(docId:string,key:string,doc:EditDocument):boolean{
  return persisted.get(doc)?.has(scope(docId,key))??false;
}
export function changedEngineeringRegions(archive:EngineeringProjectArchive):Region[]{
  return archive.regions.filter(row=>!isEngineeringRegionPersisted(archive.documentId,row.key,row.document));
}
/** A consistent read of legacy and new storage. Never delete the old archive
 * during upgrade; new revision rows overlay its exact region keys. */
export async function loadProject(documentId:string):Promise<EngineeringProjectArchive|undefined>{
  const db=await open();
  try{
    const [legacy,rows]=await new Promise<[unknown,RegionRow[]]>((resolve,reject)=>{
      const tx=db.transaction([LEGACY,REGIONS],'readonly');
      const old=tx.objectStore(LEGACY).get(documentId);
      const current=tx.objectStore(REGIONS).index(BY_DOCUMENT).getAll(documentId);
      tx.oncomplete=()=>resolve([old.result,current.result as RegionRow[]]);
      tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('V3 storage read aborted.'));
    });
    if(typeof legacy!=='string'&&!rows.length)return undefined;
    const map=new Map<string,Region>();
    if(typeof legacy==='string'){
      try{for(const row of decodeArchive(legacy).archive.regions)map.set(row.key,row);}
      catch(error){if(!rows.length)throw error;}
    }
    for(const stored of rows){
      try{
        const archive=decodeArchive(stored.encoded).archive;
        const row=archive.regions.find(r=>r.key===stored.key);
        if(archive.documentId===documentId&&row&&row.document.base.acquired.input.documentId===documentId)map.set(row.key,row);
      }catch{/* A damaged replacement must not hide a readable legacy region. */}
    }
    const regions=[...map.values()];
    for(const row of regions)markPersisted(documentId,row);
    return {version:1,documentId,regions};
  }finally{db.close();}
}
/** Serialized per-document saves, but only changed immutable region rows are
 * encoded and written. Independent region updates in other tabs are not
 * overwritten by an old whole-project snapshot. A batch commits atomically
 * within IndexedDB; PDF/OPFS publication remains a separate transaction. */
const pending=new Map<string,Promise<void>>();
export function persistProject(documentId:string,regions:ReadonlyMap<string,EditSession>):Promise<void>{
  const snapshot=makeArchive(documentId,regions);
  const prior=pending.get(documentId)??Promise.resolve();
  const task=prior.catch(()=>{}).then(async()=>{
    const changed=changedEngineeringRegions(snapshot);
    if(!changed.length)return;
    const rows:RegionRow[]=[];
    for(const row of changed){
      rows.push({documentId,key:row.key,encoded:encodeArchive({version:1,documentId,regions:[row]})});
      // Give interaction a turn between independent large regions, before
      // acquiring the short-lived storage transaction.
      if(typeof window!=='undefined'&&changed.length>1)await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    const db=await open();
    try{
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(REGIONS,'readwrite'),store=tx.objectStore(REGIONS);
        try{for(const row of rows)store.put(row);}
        catch(error){tx.abort();reject(error);return;}
        tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('Local save interrupted.'));
      });
      for(const row of changed)markPersisted(documentId,row);
    }finally{db.close();}
  });
  pending.set(documentId,task);
  void task.finally(()=>{if(pending.get(documentId)===task)pending.delete(documentId);}).catch(()=>{});
  return task;
}
/** Insert-only revision staging. The stored target is authoritative if it
 * already exists, including a target saved by another tab while preparing.
 * Native PDF content-addressed revisions can be revisited after undo. */
export async function stageEngineeringRevision(archive:EngineeringProjectArchive):Promise<{stored:Region[];existingKeys:string[]}>{
  if(!archive.regions.length)return {stored:[],existingKeys:[]};
  const rows=archive.regions.map(row=>({row,encoded:encodeArchive({version:1,documentId:archive.documentId,regions:[row]})}));
  const db=await open();
  try{
    const result=await new Promise<{stored:Region[];existingKeys:string[]}>((resolve,reject)=>{
      const tx=db.transaction([LEGACY,REGIONS],'readwrite'),store=tx.objectStore(REGIONS);
      const stored:Region[]=[],existingKeys:string[]=[];
      const legacy=tx.objectStore(LEGACY).get(archive.documentId);
      legacy.onsuccess=()=>{
        let keys=new Set<string>();
        if(typeof legacy.result==='string'){
          try{keys=new Set(decodeArchive(legacy.result).archive.regions.map(row=>row.key));}
          catch{/* Preserve an unreadable legacy record; new rows are independent. */}
        }
        for(const {row,encoded} of rows){
          const read=store.getKey([archive.documentId,row.key]);
          read.onsuccess=()=>{
            if(read.result!==undefined||keys.has(row.key)){existingKeys.push(row.key);return;}
            store.add({documentId:archive.documentId,key:row.key,encoded});stored.push(row);
          };
        }
      };
      tx.oncomplete=()=>resolve({stored,existingKeys});
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error??Error('Canvas V3 revision staging interrupted.'));
    });
    for(const row of result.stored)markPersisted(archive.documentId,row);
    return result;
  }finally{db.close();}
}
export function restoreSessions(archive:EngineeringProjectArchive,target:Map<string,EditSession>,replace=false){
  for(const r of archive.regions)if(replace||!target.has(r.key))target.set(r.key,sessionDocument(r.document));
}
