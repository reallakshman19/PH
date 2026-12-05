import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import {cadPathSha256} from '../cad-geometry/cadProjectCodec';
import {materializeNativePath,nativePathId,copyNativeGeometry} from '../engineering-canvas/nativePaths';
import {transformNativePath} from '../engineering-canvas/pathTransforms';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import type {SourceScenePath,SceneRect} from '../cad-geometry/sourceScene';
import {sceneIntersects} from '../cad-geometry/sourceScene';
import {routeToNativePath} from './canvasProjection';
import {clipCurve} from './geometry';
import type {Route} from './contracts';

/** Explicit conversion from authored CAD geometry. Existing source offsets and native content are not lost
 * or modified. Text/image/table entities stay in CAD. No conversion of sheet lengths into physical values. */
export function nativeEditsToRoutes(edits:readonly CadPathEdit[],page:number,region:SceneRect):Route[]{
  const routes:Route[]=[];
  for(const edit of edits){
    if(edit.pageNumber!==page||edit.hidden||!edit.native||edit.native.content)continue;
    let path=materializeNativePath(edit.pathId,edit.native);
    if(edit.transform)path=transformNativePath(path,edit.transform);
    if(edit.x||edit.y)path=transformNativePath(path,[1,0,0,1,edit.x,edit.y]);
    if(!sceneIntersects(path.bounds,region))continue;
    for(const [i,segment] of pathSegments(path).entries())for(const [j,curve] of clipCurve(segment,region).entries()){
      routes.push({id:JSON.stringify(['native',edit.pathId,i,j]),kind:'centerline',curve,layer:path.layerName,sourceIds:[edit.pathId+'/'+i+'/'+j]});
    }
  }
  return routes;
}
/** Snapshot routes as independent native CAD entities, preserving analytic curves.
 * Repeat publishing of the same route updates the mapped entity, not a duplicate. */
export async function routeCadEdits(routes:readonly Route[],page:number,existing:readonly CadPathEdit[],mapping:Readonly<Record<string,string>>={}){
  const ids={...mapping},entries:CadPathEdit[]=[];
  let order=existing.reduce((n,e)=>Math.max(n,(e.nativeOrder??-1)+1),0);
  for(const route of routes){
    const shape=routeToNativePath(route),native=copyNativeGeometry(shape),id=ids[route.id]??nativePathId(page);
    ids[route.id]=id;
    const prior=existing.find(e=>e.pathId===id&&e.pageNumber===page&&e.native);
    const canonical:SourceScenePath=materializeNativePath(id,native);
    entries.push({pageNumber:page,pathId:id,pathSha256:await cadPathSha256(canonical),x:0,y:0,hidden:false,native,nativeOrder:prior?.nativeOrder??order++});
  }
  return {entries,mapping:ids};
}
