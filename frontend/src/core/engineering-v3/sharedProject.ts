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
export async function captureEngineeringProject(documentId:string):Promise<EngineeringProjectArchive|undefined>{
  const map=engineeringSessions(documentId);
  if(typeof indexedDB!=='undefined'){
    const recovered=await loadProject(documentId);
    if(recovered)restoreSessions(recovered,map);
  }
  const byRegionRect=new Map<string,[string,EditSession]>();
  for(const [k,s] of map){
    const input=s.present.base.acquired.input;
    if(input.documentId!==documentId)continue;
    const dedupeKey=JSON.stringify([input.region.id,input.region.rect]);
    const existing=byRegionRect.get(dedupeKey);
    if(!existing||input.revision===documentId||s.present.serial>=existing[1].present.serial){
      byRegionRect.set(dedupeKey,[k,s]);
    }
  }
  const selected=new Map([...byRegionRect.values()]);
  return selected.size?makeArchive(documentId,selected):undefined;
}
/** The common archive contains the source PDF. Rebind region document identifiers after
 * successful publication of that exact source, leaving original geometry and edit data intact. */
export function installEngineeringProject(archive:EngineeringProjectArchive,documentId:string){
  const target=engineeringSessions(documentId);
  for(const row of archive.regions){
    const doc=row.document,input=doc.base.acquired.input;
    if(input.documentId!==archive.documentId)continue;
    const base={...doc.base,acquired:{...doc.base.acquired,input:{...input,documentId,revision:documentId}}};
    target.set(regionStorageKey(base),sessionDocument({...doc,base}));
  }
  if(typeof indexedDB!=='undefined'&&target.size){
    void persistProject(documentId,target).catch(()=>{});
  }
}
