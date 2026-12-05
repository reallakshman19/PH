import {create} from 'zustand';
import type {EditDocument} from './editing';
import type {EngineeringProjectArchive} from './projectArchive';

type Scope={current:EditDocument;baseline?:EditDocument};
type BackupState={scopes:Readonly<Record<string,Scope>>;kind?:'downloaded'|'opened'};
const EMPTY:BackupState={scopes:{}};
export const useV3ProjectBackup=create<{documents:ReadonlyMap<string,BackupState>}>(()=>({documents:new Map()}));
function replace(docId:string,change:(state:BackupState)=>BackupState){
  useV3ProjectBackup.setState(({documents})=>{
    const old=documents.get(docId)??EMPTY,next=change(old);
    if(next===old)return {documents};
    return{documents:new Map(documents).set(docId,next)};
  });
}
export function v3BackupState(docId?:string|null):BackupState{
  return (docId&&useV3ProjectBackup.getState().documents.get(docId))||EMPTY;
}
export function v3BackupChanges(state:BackupState,revision?:string|null){
  const changes=Object.values(state.scopes).filter(scope=>scope.current!==scope.baseline);
  return {total:changes.length,current:changes.filter(scope=>scope.current.base.acquired.input.revision===revision).length};
}
export function noteV3ScopeChanged(docId:string,key:string,before:EditDocument|undefined,next:EditDocument){
  if(before===next)return;
  replace(docId,state=>{
    const prior=state.scopes[key];
    if(prior?.current===next)return state;
    return {...state,scopes:{...state.scopes,[key]:{current:next,baseline:prior?prior.baseline:before}}};
  });
}
/** Called only after the exact already-produced archive is handed to the browser.
 * Newer edits remain dirty, even if they were made while this archive packed. */
export function noteV3ZipHandoff(archive:EngineeringProjectArchive){
  replace(archive.documentId,state=>{
    const scopes={...state.scopes};
    for(const {key,document} of archive.regions){
      const current=scopes[key]?.current??document;
      scopes[key]={current,baseline:document};
    }
    return {scopes,kind:'downloaded'};
  });
}
export function noteV3ScopeOpened(docId:string,key:string,document:EditDocument){
  replace(docId,state=>({kind:'opened',scopes:{...state.scopes,[key]:{current:document,baseline:document}}}));
}
