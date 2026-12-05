import {noteV3ScopeOpened} from './projectBackupState';
import type {EditSession} from './editing';
import {makeArchive,regionStorageKey,sessionDocument,type EngineeringProjectArchive} from './projectArchive';
import {loadProject,persistProject,restoreSessions} from './projectPersistence';
/** Module-scoped in-memory snapshots for the current source revision. This module is loaded
 * lazily by common Save Project; no OCR or Writer editing dependencies. */
const projects=new Map<string,Map<string,EditSession>>();
export function engineeringSessions(documentId:string):Map<string,EditSession>{
  let map=projects.get(documentId);
  if(!map){map=new Map();projects.set(documentId,map);}
  return map;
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
