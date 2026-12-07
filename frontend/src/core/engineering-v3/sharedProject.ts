import {noteV3ScopeOpened} from './projectBackupState';
import {makeArchive,regionStorageKey,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import {loadProject,persistProject,restoreSessions,stageEngineeringRevision} from './projectPersistence';
import {engineeringSessions,peekEngineeringSessions} from './projectSessions';
export {engineeringSessions} from './projectSessions';

/** Snapshot only the already active revision; no IndexedDB scan on the normal
 * PDF editing hot path. Persisted projects are hydrated by the workspace. */
export function captureActiveEngineeringRevision(documentId:string,revision:string):EngineeringProjectArchive|undefined{
  const map=peekEngineeringSessions(documentId);if(!map?.size)return undefined;
  const rows=[...map].filter(([,session])=>{const input=session.present.base.acquired.input;return input.documentId===documentId&&input.revision===revision;});
  return rows.length?makeArchive(documentId,new Map(rows)):undefined;
}
/** Recover persisted regions even when no Canvas workspace was opened in
 * this session. Existing live edits remain authoritative; only missing exact
 * revision keys are decoded and restored. */
export async function captureEngineeringRevisionForMutation(documentId:string,revision:string):Promise<{archive?:EngineeringProjectArchive;warnings:string[]}>{
  const warnings:string[]=[];
  if(typeof indexedDB!=='undefined'){
    try{
      const map=engineeringSessions(documentId);
      const recovered=await loadProject(documentId,revision,new Set(map.keys()));
      if(recovered)restoreSessions(recovered,map);
    }catch(error){warnings.push('Canvas local recovery unavailable: '+String(error));}
  }
  return {archive:captureActiveEngineeringRevision(documentId,revision),warnings};
}
export function sameEngineeringRevision(snapshot:EngineeringProjectArchive,revision:string):boolean{
  const current=captureActiveEngineeringRevision(snapshot.documentId,revision);
  return !!current&&current.regions.length===snapshot.regions.length&&current.regions.every((row,index)=>row.key===snapshot.regions[index].key&&row.document===snapshot.regions[index].document);
}
/** Pure rebind of the captured source graph to the target content revision. */
export function prepareEngineeringRevision(archive:EngineeringProjectArchive,documentId:string,revision:string):EngineeringProjectArchive{
  const regions=archive.regions.flatMap(row=>{
    const doc=row.document,input=doc.base.acquired.input;
    if(input.documentId!==archive.documentId)return [];
    const base={...doc.base,acquired:{...doc.base.acquired,input:{...input,documentId,revision}}};
    return [{key:regionStorageKey(base),document:{...doc,base}}];
  });
  return {version:1,documentId,regions};
}
export interface PreparedEngineeringRevision{
  archive:EngineeringProjectArchive;
  warnings:string[];
}
/** Persist the candidate before publishing the PDF history pointer. An
 * unreachable candidate is harmless: lookups are bound to exact PDF identity.
 * Storage denial is advisory and leaves a usable in-memory candidate. */
export async function prepareDurableEngineeringRevision(archive:EngineeringProjectArchive,documentId:string,revision:string):Promise<PreparedEngineeringRevision>{
  const candidate=prepareEngineeringRevision(archive,documentId,revision),warnings:string[]=[];
  if(candidate.regions.length!==archive.regions.length)warnings.push('Unrelated Canvas V3 source regions were not rebound.');
  const live=peekEngineeringSessions(documentId);
  const pending={...candidate,regions:candidate.regions.filter(row=>!live?.has(row.key))};
  if(pending.regions.length!==candidate.regions.length)warnings.push('Existing live Canvas V3 target edits retained.');
  if(typeof indexedDB==='undefined')return {archive:pending,warnings:[...warnings,'Canvas V3 local persistence unavailable; prepared graph retained in memory.']};
  try{
    const liveKeys=new Set(candidate.regions.filter(row=>live?.has(row.key)).map(row=>row.key));
    const {stored,existingKeys,alternatives}=await stageEngineeringRevision(candidate,liveKeys);
    if(existingKeys.length)warnings.push('Existing Canvas V3 target edits retained.');
    if(alternatives)warnings.push(alternatives+' transferred Canvas region(s) retained as alternate local recovery copies.');
    return {archive:{...pending,regions:stored},warnings};
  }catch(error){return {archive:pending,warnings:[...warnings,'Canvas V3 local persistence unavailable; prepared graph retained in memory: '+String(error)]};}
}
/** Synchronous installation only after the PDF transaction succeeds. Never
 * replace a live target edit; durable rows are already available on reload. */
export function installPreparedEngineeringRevision(prepared:PreparedEngineeringRevision):string[]{
  const {archive,warnings}=prepared,target=engineeringSessions(archive.documentId),result=[...warnings];
  for(const row of archive.regions){
    if(target.has(row.key)){result.push('Newer live Canvas V3 target edits retained.');continue;}
    target.set(row.key,sessionDocument(row.document));
    noteV3ScopeOpened(archive.documentId,row.key,row.document);
  }
  return result;
}
export async function publishEngineeringRevision(archive:EngineeringProjectArchive,documentId:string,revision:string):Promise<string[]>{
  return installPreparedEngineeringRevision(await prepareDurableEngineeringRevision(archive,documentId,revision));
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
