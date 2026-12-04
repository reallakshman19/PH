import {buildPipeCylinderMesh,buildToroidElbowMesh} from '../cad-3d/pipingVolumeBuilder';
import {buildReducerMesh} from './reducerMesh';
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
    if(c.routeIds.length!==1){if(c.kind!=='pipe')missing.push(c.id);continue;}
    if(!['pipe','elbow','reducer','flange','valve'].includes(c.kind)){missing.push(c.id);continue;}
    const id=c.routeIds[0],route=routes.get(id),edge=edges.get(id);
    const a=edge?model.solved.coordinates[edge.start]:undefined,b=edge?model.solved.coordinates[edge.end]:undefined,od=c.attributes.outsideDiameterMm,wt=c.attributes.wallThicknessMm;
    if(!route||!complete(a)||!complete(b)||!positive(od)||Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)<1e-6){missing.push(id);continue;}
    const inner=positive(wt)&&wt<od/2?od/2-wt:0;
    if(c.kind==='pipe'&&route.curve.kind==='line'){
      items.push({id,mesh:buildPipeCylinderMesh(id,a,b,od/2,inner),color:'#38bdf8'});if(!inner)solidPreviewCount++;continue;
    }
    if(c.kind==='reducer'&&route.curve.kind==='line'){
      const endOd=c.attributes.endOutsideDiameterMm,endWt=c.attributes.endWallThicknessMm;
      if(positive(endOd)){
        const endInner=positive(endWt)&&endWt<endOd/2?endOd/2-endWt:0;
        const hollow=inner>0&&endInner>0;
        items.push({id,mesh:buildReducerMesh(id,a,b,od/2,endOd/2,hollow?inner:0,hollow?endInner:0),color:'#14b8a6'});
        if(!hollow)solidPreviewCount++;continue;
      }
    }
    // Explicit envelope dimensions provide a schematic cylindrical representation,
    // not a vendor-specific valve body or flange bolt pattern.
    if((c.kind==='flange'||c.kind==='valve')&&route.curve.kind==='line'){
      items.push({id,mesh:buildPipeCylinderMesh(id,a,b,od/2,0),color:c.kind==='flange'?'#64748b':'#a78bfa'});
      solidPreviewCount++;continue;
    }
    const physical=model.physicalElbows[c.id];
    if(c.kind==='elbow'&&physical&&physical.radiusMm>od/2){items.push({id,mesh:buildToroidElbowMesh(id,physical.start,physical.tangentIn,physical.tangentOut,physical.radiusMm,physical.angleRad,od/2,inner),color:'#0ea5e9'});if(!inner)solidPreviewCount++;continue;}
    const basis=model.spatial.planeBasis;
    if(c.kind==='elbow'&&route.curve.kind==='ellipse'&&basis){
      const e=route.curve.ellipse,radius=e.rx*basis.mmPerPt,turn=Math.abs(e.sweep);
      // Only a circular calibrated orthographic bend supplies a physical radius.
      const d=(v:{x:number;y:number})=>({x:v.x*basis.x.x+v.y*basis.y.x,y:v.x*basis.x.y+v.y*basis.y.y,z:v.x*basis.x.z+v.y*basis.y.z});
      const start=pointAt(route.curve,0),end=pointAt(route.curve,1),delta=d({x:end.x-start.x,y:end.y-start.y});
      const tangent=(t:number)=>{
        const angle=e.start+e.sweep*t+e.rotation,sign=Math.sign(e.sweep),v=d({x:-Math.sin(angle)*sign,y:Math.cos(angle)*sign}),n=Math.hypot(v.x,v.y,v.z);
        return {x:v.x/n,y:v.y/n,z:v.z/n};
      };
      if(Math.abs(e.rx-e.ry)<=Math.max(1e-6,e.rx*.0001)&&turn>1e-4&&turn<Math.PI-1e-4&&radius>od/2&&Math.hypot(b.x-a.x-delta.x,b.y-a.y-delta.y,b.z-a.z-delta.z)<=Math.max(.01,radius*.0001)){
        items.push({id,mesh:buildToroidElbowMesh(id,a,tangent(0),tangent(1),radius,turn,od/2,inner),color:'#0ea5e9'});if(!inner)solidPreviewCount++;continue;
      }
    }
    missing.push(id);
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
