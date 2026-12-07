import {openDB,type DBSchema} from 'idb';
import {CUSTOM_MACRO_RECIPE_STORAGE_KEY} from '../recipes/recipeStorage';
import {withExclusiveAssetCleanup} from './workflowAssetLease';
import {WORKFLOW_ASSET_DB_NAME,type WorkflowAsset} from './workflowAssets';
interface CleanupDb extends DBSchema {assets:{key:string;value:WorkflowAsset};orphanSeen:{key:string;value:{id:string;since:number}}}
const RETENTION_MS=24*60*60*1000;
/** Scan raw saved data, including incomplete, disabled or unfamiliar recipes.
 * Conservative: a reference anywhere in saved recipe JSON protects the hash. */
export function referencedAssetKeys(serialized:string):Set<string>{
  return new Set([...serialized.matchAll(/workflow-asset:(sha256:[a-f0-9]{64}):/gi)].map(match=>match[1].toLowerCase()));
}
export interface WorkflowAssetCleanupResult {removed:number;retained:number;pending:number;warning?:string}
export async function cleanUnusedWorkflowAssets(now=Date.now()):Promise<WorkflowAssetCleanupResult>{
  try{
    const result=await withExclusiveAssetCleanup(async()=>{
      // Reading raw storage rather than the validated library avoids deleting
      // data referenced by drafts or records that a newer schema cannot load.
      const readRefs=()=>referencedAssetKeys(localStorage.getItem(CUSTOM_MACRO_RECIPE_STORAGE_KEY)??'');
      const refs=readRefs();
      const db=await openDB<CleanupDb>(WORKFLOW_ASSET_DB_NAME,2,{upgrade(database,old){if(old<1)database.createObjectStore('assets',{keyPath:'id'});if(old<2)database.createObjectStore('orphanSeen',{keyPath:'id'});}});
      try{
        const tx=db.transaction(['assets','orphanSeen'],'readwrite');
        const assets=tx.objectStore('assets'),seen=tx.objectStore('orphanSeen');
        const keys=await assets.getAllKeys();let removed=0,retained=0,pending=0;
        for(const key of keys){
          if(refs.has(key.toLowerCase())||readRefs().has(key.toLowerCase())){retained++;await seen.delete(key);continue;}
          const previous=await seen.get(key);
          // First observation marks an orphan. A second explicit cleanup after
          // retention protects recently imported / saved resources from races.
          if(!previous){await seen.put({id:key,since:now});pending++;continue;}
          if(now-previous.since<RETENTION_MS){pending++;continue;}
          if(readRefs().has(key.toLowerCase())){retained++;await seen.delete(key);continue;}
          await assets.delete(key);await seen.delete(key);removed++;
        }
        await tx.done;
        return {removed,retained,pending};
      }finally{db.close();}
    });
    return result.value??{removed:0,retained:0,pending:0,warning:result.warning};
  }catch(error){return {removed:0,retained:0,pending:0,warning:'Cleanup unavailable; remaining assets retained. '+String(error)};}
}
