import {useEffect,useMemo,useRef,useState} from 'react';
import type {EngineeringModel} from '@/core/engineering-v3/engineering';
import {drawingMeshProjection,physicalMeshProjection} from '@/core/engineering-v3/meshProjection';
import {computeScenePivotAndSpan,DEFAULT_CAMERA_3D,renderSceneMeshesToCanvas2D} from '@/core/cad-3d/software3dRenderer';
export default function V3ThreeD({model}:{model:EngineeringModel}){
  const canvas=useRef<HTMLCanvasElement>(null),drag=useRef<{x:number;y:number}|null>(null);
  const [az,setAz]=useState(45),[el,setEl]=useState(30),[zoom,setZoom]=useState(1);
  const physical=useMemo(()=>physicalMeshProjection(model),[model]);
  const [mode,setMode]=useState<'physical'|'drawing'>(physical.items.length?'physical':'drawing');
  const {items,missing,solidPreviewCount}=useMemo(()=>mode==='drawing'?drawingMeshProjection(model):physical,[mode,model,physical]);
  useEffect(()=>{const ctx=canvas.current?.getContext('2d');if(!ctx)return;const {pivot,span}=computeScenePivotAndSpan(items);
    renderSceneMeshesToCanvas2D(ctx,items,{...DEFAULT_CAMERA_3D,azimuthDeg:az,elevationDeg:el,distance:Math.max(20,span*2)/zoom},{pivotCenter:pivot,drawGroundGrid:true});
  },[items,az,el,zoom]);
  return <div className="space-y-2"><div className="flex gap-2 text-xs"><button aria-pressed={mode==='drawing'} onClick={()=>setMode('drawing')}>Drawing-space preview</button><button aria-pressed={mode==='physical'} onClick={()=>setMode('physical')}>Physical model</button><button onClick={()=>setZoom(z=>z*1.2)}>Zoom +</button><button onClick={()=>setZoom(z=>z/1.2)}>Zoom −</button><button onClick={()=>{setZoom(1);setAz(45);setEl(30);}}>Fit</button></div>
    <canvas className="w-full border" width={900} height={500} ref={canvas} aria-label={mode==='physical'?'V3 physical 3D model':'V3 drawing-space preview'} style={{touchAction:'none'}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY};}}
      onPointerMove={e=>{if(!drag.current)return;const p=drag.current;drag.current={x:e.clientX,y:e.clientY};setAz(a=>a+(e.clientX-p.x)*.8);setEl(a=>Math.max(-85,Math.min(85,a-(e.clientY-p.y)*.8)));}}
      onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}/>
    <p>{mode==='drawing'?'Sheet-space illustration in points, not physical 3D coordinates or pipe OD.':items.length+' pipe / fitting meshes · '+missing.length+' routes with incomplete physical geometry or OD · '+solidPreviewCount+' solid previews (unknown wall or fitting envelope). Valve/flange bodies are simplified envelopes; tee bodies and vendor-specific geometry remain pending.'}</p>
  </div>;
}
