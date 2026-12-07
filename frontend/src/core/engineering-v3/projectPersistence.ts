import {decodeArchive,encodeArchive,makeArchive,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import type {EditDocument,EditSession} from './editing';
import {v4 as uuid} from 'uuid';
const DB='pdf-hub-engineering-v3',LEGACY='projects',REGIONS='revision-regions',CONFLICTS='region-conflicts',BY_DOCUMENT='by-document';
type RegionRow={documentId:string;key:string;encoded:string;version?:string};
type ConflictRow=RegionRow & {version:string;createdAt:number};
type Region=EngineeringProjectArchive['regions'][number];
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,3);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains(LEGACY))db.createObjectStore(LEGACY);
      if(!db.objectStoreNames.contains(REGIONS)){
        const rows=db.createObjectStore(REGIONS,{keyPath:['documentId','key']});
        rows.createIndex(BY_DOCUMENT,'documentId');
      }
      if(!db.objectStoreNames.contains(CONFLICTS)){
        const conflicts=db.createObjectStore(CONFLICTS,{keyPath:['documentId','key','version']});
        conflicts.createIndex(BY_DOCUMENT,'documentId');
      }
    };
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>db.close();resolve(db);};
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error('Canvas V3 storage upgrade is waiting for another open tab.'));
  });
}
/** Retain the last durably observed row version per edit chain, not per tab.
 * Previously persisted immutable objects may become dirty again after undo. */
type RowVersion=string|null;
type EditLineage={expected:RowVersion};
type Ownership={lineage:EditLineage;saved?:RowVersion;conflictId?:string};
const ownership=new WeakMap<EditDocument,Map<string,Ownership>>();
const scope=(docId:string,key:string)=>JSON.stringify([docId,key]);
const token=(row:RegionRow|undefined):RowVersion=>row?(row.version?'v:'+row.version:'legacy:'+row.encoded):null;
function owner(docId:string,key:string,doc:EditDocument):Ownership{
  let entries=ownership.get(doc);
  if(!entries){entries=new Map();ownership.set(doc,entries);}
  const id=scope(docId,key);
  let state=entries.get(id);
  if(!state){state={lineage:{expected:null}};entries.set(id,state);}
  return state;
}
export function inheritEngineeringRegionPersistence(docId:string,key:string,before:EditDocument|undefined,next:EditDocument){
  if(!before||before===next)return;
  const previous=owner(docId,key,before),current=owner(docId,key,next);
  if(current.lineage===previous.lineage)return;
  current.lineage=previous.lineage;current.saved=undefined;current.conflictId=undefined;
}
function markPersisted(docId:string,row:Region,version:RowVersion){
  const state=owner(docId,row.key,row.document);
  state.lineage.expected=version;state.saved=version;state.conflictId=undefined;
}
export function isEngineeringRegionPersisted(docId:string,key:string,doc:EditDocument):boolean{
  const state=owner(docId,key,doc);
  return state.saved!==undefined&&state.saved===state.lineage.expected;
}
export function changedEngineeringRegions(archive:EngineeringProjectArchive):Region[]{
  return archive.regions.filter(row=>!isEngineeringRegionPersisted(archive.documentId,row.key,row.document));
}
export interface EngineeringPersistenceResult {
  saved:number;
  alternatives:number;
}
export async function countEngineeringRegionConflicts(documentId:string):Promise<number>{
  const db=await open();
  try{return await new Promise<number>((resolve,reject)=>{
    const tx=db.transaction(CONFLICTS,'readonly'),request=tx.objectStore(CONFLICTS).index(BY_DOCUMENT).count(documentId);
    tx.oncomplete=()=>resolve(request.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('Recovery read interrupted.'));
  });}finally{db.close();}
}
/** Export alternatives as ordinary importable V3 archives, without replacing
 * the current canonical region or acknowledging unrelated unsaved edits. */
export async function exportEngineeringRegionConflicts(documentId:string):Promise<Blob>{
  const db=await open();
  try{
    const rows=await new Promise<ConflictRow[]>((resolve,reject)=>{
      const tx=db.transaction(CONFLICTS,'readonly'),request=tx.objectStore(CONFLICTS).index(BY_DOCUMENT).getAll(documentId);
      tx.oncomplete=()=>resolve(request.result as ConflictRow[]);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('Recovery read interrupted.'));
    });
    const {default:JSZip}=await import('jszip'),zip=new JSZip();
    for(const [index,row] of rows.entries())zip.file('alternate-'+(index+1)+'-'+row.version+'.json',row.encoded);
    zip.file('README.txt','Each JSON file is a separately retained Canvas V3 edit. Unzip, open the matching source PDF and import one JSON through V3 project import. Export the current project first if you want to preserve it.');
    return zip.generateAsync({type:'blob'});
  }finally{db.close();}
}
/** A consistent read of legacy and new storage. Never delete the old archive
 * during upgrade; new revision rows overlay its exact region keys. */
export async function loadProject(documentId:string,revision?:string,skipKeys?:ReadonlySet<string>):Promise<EngineeringProjectArchive|undefined>{
  const db=await open();
  try{
    const [legacy,rows]=await new Promise<[unknown,RegionRow[]]>((resolve,reject)=>{
      const tx=db.transaction([LEGACY,REGIONS],'readonly');
      const old=tx.objectStore(LEGACY).get(documentId);
      const store=tx.objectStore(REGIONS);
      // Storage keys are JSON tuples beginning with the exact revision.
      // Prefix range avoids reading all previous revision geometry.
      const prefix=revision===undefined?undefined:JSON.stringify([revision]).slice(0,-1)+',';
      const current=prefix===undefined?store.index(BY_DOCUMENT).getAll(documentId):
        store.getAll(IDBKeyRange.bound([documentId,prefix],[documentId,prefix+'\uffff']));
      tx.oncomplete=()=>resolve([old.result,current.result as RegionRow[]]);
      tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('V3 storage read aborted.'));
    });
    if(typeof legacy!=='string'&&!rows.length)return undefined;
    const map=new Map<string,Region>(),versions=new Map<string,RowVersion>();
    if(typeof legacy==='string'){
      try{for(const row of decodeArchive(legacy).archive.regions){
        if(!skipKeys?.has(row.key)&&(revision===undefined||row.document.base.acquired.input.revision===revision))map.set(row.key,row);
      }}
      catch(error){if(!rows.length)throw error;}
    }
    for(const stored of rows){
      if(skipKeys?.has(stored.key))continue;
      try{
        const archive=decodeArchive(stored.encoded).archive;
        const row=archive.regions.find(r=>r.key===stored.key);
        if(archive.documentId===documentId&&row&&row.document.base.acquired.input.documentId===documentId&&(revision===undefined||row.document.base.acquired.input.revision===revision)){map.set(row.key,row);versions.set(row.key,token(stored));}
      }catch{/* A damaged replacement must not hide a readable legacy region. */}
    }
    const regions=[...map.values()];
    for(const row of regions)markPersisted(documentId,row,versions.get(row.key)??null);
    return {version:1,documentId,regions};
  }finally{db.close();}
}
/** Serialized per-document saves, but only changed immutable region rows are
 * encoded and written. Independent region updates in other tabs are not
 * overwritten by an old whole-project snapshot. A batch commits atomically
 * within IndexedDB; PDF/OPFS publication remains a separate transaction. */
const pending=new Map<string,Promise<EngineeringPersistenceResult>>();
export function persistProject(documentId:string,regions:ReadonlyMap<string,EditSession>):Promise<EngineeringPersistenceResult>{
  const snapshot=makeArchive(documentId,regions);
  const prior=pending.get(documentId)??Promise.resolve();
  const task=prior.catch(()=>{}).then(async()=>{
    const changed=changedEngineeringRegions(snapshot);
    if(!changed.length)return {saved:0,alternatives:0};
    const rows:{region:Region;record:ConflictRow;state:Ownership}[]=[];
    for(const row of changed){
      const state=owner(documentId,row.key,row.document);
      rows.push({region:row,state,record:{documentId,key:row.key,encoded:encodeArchive({version:1,documentId,regions:[row]}),version:state.conflictId??uuid(),createdAt:Date.now()}});
      // Give interaction a turn between independent large regions, before
      // acquiring the short-lived storage transaction.
      if(typeof window!=='undefined'&&changed.length>1)await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    const db=await open();
    try{
      const accepted:typeof rows=[],conflicted:typeof rows=[];
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction([REGIONS,CONFLICTS],'readwrite'),store=tx.objectStore(REGIONS),alternates=tx.objectStore(CONFLICTS);
        try{for(const entry of rows){
          const {record,state}=entry,read=store.get([documentId,record.key]);
          read.onsuccess=()=>{
            try{
              if(token(read.result as RegionRow|undefined)!==state.lineage.expected){
                alternates.put(record);conflicted.push(entry);
              }else{
                store.put(record);accepted.push(entry);
              }
            }catch(error){tx.abort();reject(error);}
          };
        }}
        catch(error){tx.abort();reject(error);return;}
        tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('Local save interrupted.'));
      });
      for(const {region,record} of accepted)markPersisted(documentId,region,token(record));
      for(const {state,record} of conflicted)state.conflictId=record.version;
      return {saved:accepted.length,alternatives:conflicted.length};
    }finally{db.close();}
  });
  pending.set(documentId,task);
  void task.finally(()=>{if(pending.get(documentId)===task)pending.delete(documentId);}).catch(()=>{});
  return task;
}
/** Insert-only revision staging. The stored target is authoritative if it
 * already exists, including a target saved by another tab while preparing.
 * Native PDF content-addressed revisions can be revisited after undo. */
export async function stageEngineeringRevision(archive:EngineeringProjectArchive,liveKeys:ReadonlySet<string>=new Set()):Promise<{stored:Region[];existingKeys:string[];alternatives:number}>{
  if(!archive.regions.length)return {stored:[],existingKeys:[],alternatives:0};
  const rows=archive.regions.map(row=>({row,encoded:encodeArchive({version:1,documentId:archive.documentId,regions:[row]}),version:uuid()}));
  const db=await open();
  try{
    const result=await new Promise<{stored:Region[];existingKeys:string[];alternatives:number}>((resolve,reject)=>{
      const tx=db.transaction([LEGACY,REGIONS,CONFLICTS],'readwrite'),store=tx.objectStore(REGIONS),alternates=tx.objectStore(CONFLICTS);
      const stored:Region[]=[],existingKeys:string[]=[];
      let alternatives=0;
      const legacy=tx.objectStore(LEGACY).get(archive.documentId);
      legacy.onsuccess=()=>{
        const legacyRows=new Map<string,Region>();
        if(typeof legacy.result==='string'){
          try{for(const row of decodeArchive(legacy.result).archive.regions)legacyRows.set(row.key,row);}
          catch{/* Preserve an unreadable legacy record; new rows are independent. */}
        }
        for(const {row,encoded,version} of rows){
          const read=store.get([archive.documentId,row.key]);
          read.onsuccess=()=>{
            try{
              const current=read.result as RegionRow|undefined,old=legacyRows.get(row.key);
              if(current||old||liveKeys.has(row.key)){
                existingKeys.push(row.key);
                const prior=current?.encoded??(old?encodeArchive({version:1,documentId:archive.documentId,regions:[old]}):undefined);
                if(prior!==encoded||liveKeys.has(row.key)){
                  alternates.put({documentId:archive.documentId,key:row.key,encoded,version,createdAt:Date.now()});alternatives++;
                }
                return;
              }
              store.add({documentId:archive.documentId,key:row.key,encoded,version});stored.push(row);
            }catch(error){tx.abort();reject(error);}
          };
        }
      };
      tx.oncomplete=()=>resolve({stored,existingKeys,alternatives});
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error??Error('Canvas V3 revision staging interrupted.'));
    });
    const versions=new Map(rows.map(entry=>[entry.row.key,entry.version]));
    for(const row of result.stored)markPersisted(archive.documentId,row,'v:'+versions.get(row.key)!);
    return result;
  }finally{db.close();}
}
export function restoreSessions(archive:EngineeringProjectArchive,target:Map<string,EditSession>,replace=false){
  for(const r of archive.regions)if(replace||!target.has(r.key))target.set(r.key,sessionDocument(r.document));
}
