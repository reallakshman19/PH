import {buildPipeCylinderMesh} from '../cad-3d/pipingVolumeBuilder';
import type {SceneRenderMeshItem} from '../cad-3d/software3dRenderer';
import type {Point3D} from '../cad-3d/types';
import type {EngineeringModel} from './engineering';
import type {PartialPoint3} from './spatial';
import {pointAt,curveLength} from './geometry';
const complete=(p:PartialPoint3|undefined):p is Point3D=>!!p&&[p.x,p.y,p.z].every(n=>typeof n==='number'&&Number.isFinite(n));
const positive=(v:number|undefined):v is number=>v!==undefined&&Number.isFinite(v)&&v>0;
export interface MeshProjection{items:SceneRenderMeshItem[];missing:string[];mode:'physical'|'drawing';solidPreviewCount:number}
export function physicalMeshProjection(model:EngineeringModel):MeshProjection{
  const items:SceneRenderMeshItem[]=[],missing:string[]=[];let solidPreviewCount=0;
  const routes=new Map(model.result.routes.map(r=>[r.id,r])),edges=new Map(model.topology.graph.edges.map(e=>[e.routeId,e]));
  for(const c of model.components){
    if(c.kind!=='pipe'||c.routeIds.length!==1)continue;
    const id=c.routeIds[0],route=routes.get(id),edge=edges.get(id);
    const a=edge?model.solved.coordinates[edge.start]:undefined,b=edge?model.solved.coordinates[edge.end]:undefined,od=c.attributes.outsideDiameterMm,wt=c.attributes.wallThicknessMm;
    if(route?.curve.kind!=='line'||!complete(a)||!complete(b)||!positive(od)||Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)<1e-6){missing.push(id);continue;}
    const inner=positive(wt)&&wt<od/2?od/2-wt:0;if(!inner)solidPreviewCount++;
    items.push({id,mesh:buildPipeCylinderMesh(id,a,b,od/2,inner),color:'#38bdf8'});
  }
  return {items,missing,mode:'physical',solidPreviewCount};
}
/** Explicit sheet-space view. This preserves unknown routes as visual objects without assigning
 * engineering OD, elevation or length. Mesh units here are sheet points, not millimetres. */
export function drawingMeshProjection(model:EngineeringModel):MeshProjection{
  const items:SceneRenderMeshItem[]=[],missing:string[]=[];
  const rect=model.result.acquired.input.region.rect;
  const point=(r:typeof model.result.routes[number],t:number):Point3D=>{const p=pointAt(r.curve,t);return {x:p.x-rect.x,y:rect.y-p.y,z:0};};
  for(const r of model.result.routes){
    const width=positive(r.graphicalWidthPt)?r.graphicalWidthPt:Math.max(1,Math.min(rect.width,rect.height)*.004);
    const steps=r.curve.kind==='line'?1:Math.min(96,Math.max(8,Math.ceil(curveLength(r.curve)/Math.max(1,width/2))));
    for(let i=0;i<steps;i++){
      const a=point(r,i/steps),b=point(r,(i+1)/steps),id=r.id+'/'+i;
      if(Math.hypot(b.x-a.x,b.y-a.y)<1e-6)continue;
      items.push({id,mesh:buildPipeCylinderMesh(id,a,b,width/2,0,8),color:'#94a3b8'});
    }
  }
  return {items,missing,mode:'drawing',solidPreviewCount:items.length};
}
