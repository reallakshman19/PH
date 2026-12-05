import {cadPathSha256,parseCadEdits,type CadPathEdit} from '../cad-geometry/cadProjectCodec';
import type {SceneRect,SourceScene,SourceScenePath} from '../cad-geometry/sourceScene';
import {materializeNativePath} from '../engineering-canvas/nativePaths';
import {pathPaintBounds} from '../engineering-canvas/pathBounds';
import {transformNativePath} from '../engineering-canvas/pathTransforms';

export type LegacyCadIgnoredReason='different-page'|'existing-v3-id'|'duplicate-legacy-id'|'invalid-edit'
  |'no-contained-source-path'|'source-hash-mismatch'|'source-hash-unavailable'|'authored-outside-region';
export interface LegacyCadMigration {
  edits:CadPathEdit[];
  migrated:{sourcePaths:number;authored:number};
  ignored:{pathId:string;reason:LegacyCadIgnoredReason}[];
}

function contains(outer:SceneRect,inner:SceneRect):boolean {
  return Object.values(outer).every(Number.isFinite)&&Object.values(inner).every(Number.isFinite)
    &&outer.width>0&&outer.height>0&&inner.width>=0&&inner.height>=0
    &&inner.x>=outer.x&&inner.y>=outer.y
    &&inner.x+inner.width<=outer.x+outer.width&&inner.y+inner.height<=outer.y+outer.height;
}

function authoredPlacement(edit:CadPathEdit):SceneRect|null {
  if(!edit.native)return null;
  const native=materializeNativePath(edit.pathId,edit.native);
  const rendered=edit.transform?transformNativePath(native,edit.transform):native;
  const bounds=pathPaintBounds(rendered);
  return bounds?{...bounds,x:bounds.x+edit.x,y:bounds.y+edit.y}:null;
}

/**
 * Select PDF-backed legacy edits for the exact current revision and one contained source region.
 * The caller must fetch legacy edits using editsForCadPreview(owner) and recheck the owner and
 * latest V3 IDs before committing the returned, independent copies. No source or editor is changed.
 */
export async function collectLegacyCadMigration(
  scene:SourceScene,legacy:readonly CadPathEdit[],current:readonly CadPathEdit[],signal?:AbortSignal,
):Promise<LegacyCadMigration>{
  signal?.throwIfAborted();
  const existing=new Set(current.map(edit=>edit.pathId));
  const pathById=new Map<string,SourceScenePath|null>();
  for(const path of scene.paths){
    pathById.set(path.id,!pathById.has(path.id)&&contains(scene.region,path.bounds)?path:null);
  }
  const seenLegacy=new Set<string>(),duplicates=new Set<string>();
  for(const edit of legacy){
    if(edit.pageNumber!==scene.pageNumber)continue;
    if(seenLegacy.has(edit.pathId))duplicates.add(edit.pathId);
    seenLegacy.add(edit.pathId);
  }
  const output:LegacyCadMigration={edits:[],migrated:{sourcePaths:0,authored:0},ignored:[]};
  for(const original of legacy){
    signal?.throwIfAborted();
    const reject=(reason:LegacyCadIgnoredReason)=>output.ignored.push({pathId:original.pathId,reason});
    if(original.pageNumber!==scene.pageNumber){reject('different-page');continue;}
    if(existing.has(original.pathId)){reject('existing-v3-id');continue;}
    if(duplicates.has(original.pathId)){reject('duplicate-legacy-id');continue;}
    let edit:CadPathEdit;
    try{[edit]=parseCadEdits([original],3);}
    catch{reject('invalid-edit');continue;}
    if(edit.native){
      let bounds:SceneRect|null;
      try{bounds=authoredPlacement(edit);}
      catch{reject('invalid-edit');continue;}
      if(!bounds||!contains(scene.region,bounds)){reject('authored-outside-region');continue;}
      output.migrated.authored++;
    }else{
      const source=pathById.get(edit.pathId);
      if(!source){reject('no-contained-source-path');continue;}
      let hash:string;
      try{hash=await cadPathSha256(source);}
      catch{signal?.throwIfAborted();reject('source-hash-unavailable');continue;}
      signal?.throwIfAborted();
      if(hash!==edit.pathSha256){reject('source-hash-mismatch');continue;}
      // The source's identity and original crop govern admission, even when an edit moved it away.
      output.migrated.sourcePaths++;
    }
    output.edits.push(edit);
  }
  return output;
}
