import {useEffect,useMemo,useRef,useState} from 'react';
import type {EngineeringModel} from '@/core/engineering-v3/engineering';
import {buildPipeCylinderMesh} from '@/core/cad-3d/pipingVolumeBuilder';
import {computeScenePivotAndSpan,DEFAULT_CAMERA_3D,renderSceneMeshesToCanvas2D,type SceneRenderMeshItem} from '@/core/cad-3d/software3dRenderer';
import type {Point3D} from '@/core/cad-3d/types';
import type {PartialPoint3} from '@/core/engineering-v3/spatial';
const complete=(p:PartialPoint3|undefined):p is Point3D=>!!p&&[p.x,p.y,p.z].every(n=>typeof n==='number'&&Number.isFinite(n));
export default function V3ThreeD({model}:{model:EngineeringModel}){
  const canvas=useRef<HTMLCanvasElement>(null),drag=useRef<{x:number;y:number}|null>(null);
  const [az,setAz]=useState(45),[el,setEl]=useState(30),[zoom,setZoom]=useState(1);
  const {items,missing}=useMemo(()=>{
    const items:SceneRenderMeshItem[]=[],missing:string[]=[];
    for(const c of model.components){
      if(c.kind!=='pipe'||c.routeIds.length!==1)continue;
      const id=c.routeIds[0],route=model.result.routes.find(r=>r.id===id),edge=model.topology.graph.edges.find(e=>e.routeId===id);
      const a=edge?model.solved.coordinates[edge.start]:undefined,b=edge?model.solved.coordinates[edge.end]:undefined,od=c.attributes.outsideDiameterMm,wt=c.attributes.wallThicknessMm;
      if(route?.curve.kind!=='line'||!complete(a)||!complete(b)||!(od&&od>0&&Number.isFinite(od))||Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)<1e-6){missing.push(id);continue;}
      items.push({id,mesh:buildPipeCylinderMesh(id,a,b,od/2,wt&&wt>0&&wt<od/2?od/2-wt:0),color:'#38bdf8'});
    }
    return {items,missing};
  },[model]);
  useEffect(()=>{const ctx=canvas.current?.getContext('2d');if(!ctx)return;const {pivot,span}=computeScenePivotAndSpan(items);
    renderSceneMeshesToCanvas2D(ctx,items,{...DEFAULT_CAMERA_3D,azimuthDeg:az,elevationDeg:el,distance:Math.max(20,span*2)/zoom},{pivotCenter:pivot,drawGroundGrid:true});
  },[items,az,el,zoom]);
  return <div className="space-y-2"><div className="flex gap-2 text-xs"><button onClick={()=>setZoom(z=>z*1.2)}>Zoom +</button><button onClick={()=>setZoom(z=>z/1.2)}>Zoom −</button><button onClick={()=>{setZoom(1);setAz(45);setEl(30);}}>Fit</button></div>
    <canvas className="w-full border" width={900} height={500} ref={canvas} aria-label="V3 physical 3D model" style={{touchAction:'none'}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY};}}
      onPointerMove={e=>{if(!drag.current)return;const p=drag.current;drag.current={x:e.clientX,y:e.clientY};setAz(a=>a+(e.clientX-p.x)*.8);setEl(a=>Math.max(-85,Math.min(85,a-(e.clientY-p.y)*.8)));}}
      onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}/>
    <p>{items.length} straight pipe meshes · {missing.length} drawing routes without complete physical geometry or OD. Missing wall renders solid preview; fitting meshes are not yet generated.</p>
  </div>;
}
