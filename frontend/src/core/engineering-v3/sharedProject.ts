import {noteV3ScopeOpened} from './projectBackupState';
import {makeArchive,regionStorageKey,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import {loadProject,persistProject,restoreSessions} from './projectPersistence';
import {engineeringSessions,peekEngineeringSessions} from './projectSessions';
export {engineeringSessions} from './projectSessions';

/** Snapshot only the already active revision; no IndexedDB scan on the normal
 * PDF editing hot path. Persisted projects are hydrated by the workspace. */
export function captureActiveEngineeringRevision(documentId:string,revision:string):EngineeringProjectArchive|undefined{
  const map=peekEngineeringSessions(documentId);if(!map?.size)return undefined;
  const rows=[...map].filter(([,session])=>{const input=session.present.base.acquired.input;return input.documentId===documentId&&input.revision===revision;});
  return rows.length?makeArchive(documentId,new Map(rows)):undefined;
}
export function sameEngineeringRevision(snapshot:EngineeringProjectArchive,revision:string):boolean{
  const current=captureActiveEngineeringRevision(snapshot.documentId,revision);
  return !!current&&current.regions.length===snapshot.regions.length&&current.regions.every((row,index)=>row.key===snapshot.regions[index].key&&row.document===snapshot.regions[index].document);
}
/** Adopt a computed revision only after the PDF transaction succeeds. Old
 * revisions retain their complete graphs; a pre-existing target edit wins. */
export async function publishEngineeringRevision(archive:EngineeringProjectArchive,documentId:string,revision:string):Promise<string[]>{
  const target=engineeringSessions(documentId),warnings:string[]=[];
  // Only a V3 publication reads the target archive, never an ordinary PDF
  // operation. Preserve already persisted target edits before adopting data.
  if(typeof indexedDB!=='undefined'){
    try{const existing=await loadProject(documentId);if(existing)restoreSessions(existing,target);}
    catch(error){warnings.push('Existing local Canvas V3 target could not be read: '+String(error));}
  }
  for(const row of archive.regions){
    const doc=row.document,input=doc.base.acquired.input;
    if(input.documentId!==archive.documentId){warnings.push('An unrelated Canvas V3 region was not rebound.');continue;}
    const base={...doc.base,acquired:{...doc.base.acquired,input:{...input,documentId,revision}}};
    const key=regionStorageKey(base);
    if(target.has(key)){warnings.push('Existing Canvas V3 target edits were retained for '+input.region.name+'.');continue;}
    const session=sessionDocument({...doc,base});target.set(key,session);
    noteV3ScopeOpened(documentId,key,session.present);
  }
  if(typeof indexedDB!=='undefined'&&target.size){
    try{await persistProject(documentId,target);}catch(error){warnings.push('Canvas V3 revision remains in memory; local persistence unavailable: '+String(error));}
  }
  return warnings;
}
export async function captureEngineeringProject(documentId:string,sourceRevisionId=documentId):Promise<EngineeringProjectArchive|undefined>{
  const map=engineeringSessions(documentId);
  if(typeof indexedDB!=='undefined'){
    const recovered=await loadProject(documentId);
    if(recovered)restoreSessions(recovered,map);
  }
  // Never choose between revisions by edit serial or map order. The caller
  // binds the snapshot to the exact source bytes it is packaging.
  const selected=new Map([...map].filter(([,session])=>{
    const input=session.present.base.acquired.input;
    return input.documentId===documentId&&input.revision===sourceRevisionId;
  }));
  return selected.size?makeArchive(documentId,selected):undefined;
}
/** The common archive contains the source PDF. Rebind region document identifiers after
 * successful publication of that exact source, leaving original geometry and edit data intact. */
export function installEngineeringProject(archive:EngineeringProjectArchive,documentId:string,activeRevisionId=documentId){
  const target=engineeringSessions(documentId);
  for(const row of archive.regions){
    const doc=row.document,input=doc.base.acquired.input;
    if(input.documentId!==archive.documentId)continue;
    const base={...doc.base,acquired:{...doc.base.acquired,input:{...input,documentId,revision:activeRevisionId}}};
    const key=regionStorageKey(base),session=sessionDocument({...doc,base});
    target.set(key,session);
    noteV3ScopeOpened(documentId,key,session.present);
  }
  if(typeof indexedDB!=='undefined'&&target.size){
    void persistProject(documentId,target).catch(()=>{});
  }
}
