import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {editsForCadPreview} from '@/core/cad-modeling/cadProjectEditsStore';
import {isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import {profileForRegion} from './contracts';
import {createEditSession,dispatchEngineering} from './editing';
import {collectLegacyCadMigration} from './legacyCadMigration';
import {loadProject,restoreSessions} from './projectPersistence';
import {resolveRegionProfile} from './regionProfile';
import {engineeringSessions} from './sharedProject';

/** Restore the current V3 scope before considering any legacy data. The legacy
 * copy is a one-time compatibility read, not a second authoritative editor. */
export async function recoverNativeSourceScope(
  source:SourceScenePreview,region:SourceRegion,signal:AbortSignal,
):Promise<{restored:number;localRecoveryUnavailable?:boolean}>{
  const {owner}=source;
  const current=()=>!signal.aborted&&isDocumentMutationOwnerCurrent(owner);
  if(!current())return{restored:0};
  const documentId=owner.session.documentKey??region.id,revision=owner.session.activeRevisionId??documentId;
  const key=JSON.stringify([revision,region.id,region.rect]);
  const sessions=engineeringSessions(documentId);
  if(!sessions.has(key)&&typeof indexedDB!=='undefined'){
    try{
      const saved=await loadProject(documentId);
      if(!current())return{restored:0};
      if(saved)restoreSessions(saved,sessions);
    }catch{return{restored:0,localRecoveryUnavailable:current()};}
  }
  if(sessions.has(key)||!current())return{restored:0};
  const legacy=editsForCadPreview(owner);
  if(!legacy.length)return{restored:0};
  const migrated=await collectLegacyCadMigration(source.scene,legacy,[],signal);
  if(!migrated.edits.length||sessions.has(key)||!current())return{restored:0};
  const resolved=resolveRegionProfile(region);
  const engineeringProfile=resolved.engineeringProfile??{...profileForRegion(region),purpose:resolved.purpose};
  const acquired={input:{documentId,revision,region},paths:[],text:[],ocr:[],raster:[],notes:['Source not acquired']};
  const empty=createEditSession({acquired,profile:engineeringProfile,routes:[],remainingPathIds:[],notes:[]},undefined,{...resolved,engineeringProfile});
  const imported=dispatchEngineering(empty,{type:'native-transaction',commands:migrated.edits.map(after=>({id:after.pathId,after}))});
  sessions.set(key,{...imported,past:[],future:[]});
  return{restored:migrated.edits.length};
}
