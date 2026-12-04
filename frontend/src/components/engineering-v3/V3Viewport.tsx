import {useLayoutEffect,useMemo,useRef,useState,type PointerEvent} from 'react';
import type {CadPathEdit} from '@/core/cad-geometry/cadProjectCodec';
import {materializeNativePath} from '@/core/engineering-canvas/nativePaths';
import {transformNativePath} from '@/core/engineering-canvas/pathTransforms';
import type {Route} from '@/core/engineering-v3/contracts';
import type {SceneRect} from '@/core/cad-geometry/sourceScene';
import type {CadHarvestedPath,Point2D} from '@/core/cad-geometry/types';
import {routeToNativePath,extentForPaths} from '@/core/engineering-v3/canvasProjection';
import {buildPath} from '@/core/engineering-canvas/buildCanvasPath';
import {pathGeometryBounds,expandBounds} from '@/core/engineering-canvas/pathBounds';
import {snapPathPoint} from '@/core/engineering-canvas/pathSnap';
import {pointAt} from '@/core/engineering-v3/geometry';
import {NativePathScene} from '@/core/engineering-canvas/pathScene';
import {WeightedCache} from '@/core/engineering-canvas/weightedCache';
const noPlacements=new Map<string,import('@/core/engineering-canvas/pathScene').PathPlacement>();
export default function V3Viewport({routes,nativeEdits,remainingPaths,remainingPathIds,region,reference,pageWidth,pageHeight,selected,onSelect,onMove,onDraw}:{routes:readonly Route[];nativeEdits:readonly CadPathEdit[];remainingPaths:readonly CadHarvestedPath[];remainingPathIds:readonly string[];region:SceneRect;reference:ImageData;pageWidth:number;pageHeight:number;selected:readonly string[];onSelect:(id:string,add:boolean)=>void;onMove:(delta:Point2D)=>void;onDraw:(a:Point2D,b:Point2D)=>void}){
  const host=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null);
  const source=useMemo(()=>{const c=document.createElement('canvas');c.width=reference.width;c.height=reference.height;c.getContext('2d')?.putImageData(reference,0,0);return c;},[reference]);
  const {paths,index}=useMemo(()=>{const paths=routes.map(routeToNativePath);return {paths,index:new NativePathScene(paths)};},[routes]);
  const authored=useMemo(()=>nativeEdits.flatMap(e=>{if(!e.native||e.hidden||e.native.content)return [];try{let p=materializeNativePath(e.pathId,e.native);if(e.transform)p=transformNativePath(p,e.transform);if(e.x||e.y)p=transformNativePath(p,[1,0,0,1,e.x,e.y]);return [p];}catch{return [];}}),[nativeEdits]);
  const authoredIndex=useMemo(()=>new NativePathScene(authored),[authored]);
  const originals=useMemo(()=>{const ids=new Set(remainingPathIds);return remainingPaths.filter(p=>ids.has(p.id)&&!p.content&&p.paintingOp!=='clip-only').flatMap(p=>{const bounds=pathGeometryBounds(p);return bounds?[{...p,bounds:expandBounds(bounds,Math.max(.5,p.strokeWidth))}]:[];});},[remainingPaths,remainingPathIds]);
  const originalIndex=useMemo(()=>new NativePathScene(originals),[originals]);
  const extent=useMemo(()=>extentForPaths(region,[...paths,...authored]),[region,paths,authored]);
  const cache=useMemo(()=>new WeightedCache<ReturnType<typeof routeToNativePath>,Path2D>(10000,200000),[]);
  const [showRemaining,setShowRemaining]=useState(true);
  const [size,setSize]=useState({w:640,h:460}),[zoom,setZoom]=useState(1),[pan,setPan]=useState({x:0,y:0}),[display,setDisplay]=useState<'overlay'|'source'|'paths'>('overlay'),[tool,setTool]=useState<'select'|'move'|'pan'|'line'>('select');
  const [snap,setSnap]=useState(true),[draft,setDraft]=useState<Point2D>();
  const drag=useRef<{x:number;y:number;pan:Point2D}|null>(null);
  useLayoutEffect(()=>{const el=host.current;if(!el)return;const update=()=>setSize({w:Math.max(1,el.clientWidth),h:Math.max(1,el.clientHeight)});update();const ro=new ResizeObserver(update);ro.observe(el);return()=>ro.disconnect();},[]);
  const scale=Math.max(.0001,Math.min(size.w/extent.width,size.h/extent.height))*zoom;
  const origin={x:(size.w-extent.width*scale)/2+pan.x-extent.x*scale,y:(size.h-extent.height*scale)/2+pan.y-extent.y*scale};
  const getPath=(p:ReturnType<typeof routeToNativePath>)=>{let v=cache.get(p);if(!v){v=buildPath(p,0,0);cache.set(p,v,4+p.subpaths.reduce((n,s)=>n+s.operations.length*3,0));}return v;};
  useLayoutEffect(()=>{
    const c=canvas.current,ctx=c?.getContext('2d');if(!c||!ctx)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);c.width=Math.ceil(size.w*dpr);c.height=Math.ceil(size.h*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#fff';ctx.fillRect(0,0,size.w,size.h);
    ctx.translate(origin.x,origin.y);ctx.scale(scale,scale);
    if(display!=='paths'){ctx.save();ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();ctx.globalAlpha=display==='overlay'?.55:1;ctx.drawImage(source,0,0,pageWidth,pageHeight);ctx.restore();}
    if(display!=='source'){
      const visible={x:-origin.x/scale,y:-origin.y/scale,width:size.w/scale,height:size.h/scale},chosen=new Set(selected);
      if(showRemaining){ctx.save();ctx.beginPath();ctx.rect(region.x,region.y,region.width,region.height);ctx.clip();
        for(const e of originalIndex.query(visible,noPlacements)){
          const p=e.shape;ctx.save();for(const clip of p.clips??[])ctx.clip(buildPath(clip,0,0),clip.rule);
          ctx.globalAlpha=.65;ctx.strokeStyle=p.strokeColor??'#64748b';ctx.fillStyle=p.fillColor??'#94a3b8';ctx.lineWidth=Math.max(.5/scale,p.strokeWidth);ctx.setLineDash(p.dashArray??[]);
          const native=getPath(p);if(p.paintingOp.includes('fill'))ctx.fill(native,p.paintingOp.includes('even-odd')?'evenodd':'nonzero');if(p.paintingOp.includes('stroke'))ctx.stroke(native);ctx.restore();
        }ctx.restore();}
      for(const e of authoredIndex.query(visible,noPlacements)){const p=e.shape;ctx.save();ctx.strokeStyle=chosen.has(p.id)?'#dc2626':p.strokeColor??'#475569';ctx.fillStyle=p.fillColor??'#94a3b8';ctx.lineWidth=Math.max((chosen.has(p.id)?3:.5)/scale,p.strokeWidth);ctx.setLineDash(p.dashArray??[]);const path=getPath(p);if(p.paintingOp.includes('fill'))ctx.fill(path,p.paintingOp.includes('even-odd')?'evenodd':'nonzero');if(p.paintingOp.includes('stroke'))ctx.stroke(path);ctx.restore();}
      for(const e of index.query(visible,noPlacements)){ctx.strokeStyle=chosen.has(e.shape.id)?'#dc2626':'#0369a1';ctx.lineWidth=(chosen.has(e.shape.id)?3:1.5)/scale;ctx.stroke(getPath(e.shape));}
    }
    if(draft&&display!=='source'){ctx.fillStyle='#dc2626';ctx.beginPath();ctx.arc(draft.x,draft.y,4/scale,0,Math.PI*2);ctx.fill();}
  });
  function snapAt(target:Point2D,exclude:ReadonlySet<string>=new Set(),start?:Point2D){
    if(!snap)return target;
    const tol=8/scale,box={x:target.x-tol,y:target.y-tol,width:2*tol,height:2*tol};
    return snapPathPoint(target,tol,[...index.query(box,noPlacements),...authoredIndex.query(box,noPlacements)].filter(e=>!exclude.has(e.shape.id)),undefined,start)?.point??target;
  }
  function down(e:PointerEvent<HTMLCanvasElement>){if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,pan};}
  function move(e:PointerEvent<HTMLCanvasElement>){if(drag.current&&tool==='pan')setPan({x:drag.current.pan.x+e.clientX-drag.current.x,y:drag.current.pan.y+e.clientY-drag.current.y});}
  function up(e:PointerEvent<HTMLCanvasElement>){
    const d=drag.current;drag.current=null;if(!d)return;
    if(tool==='pan'||display==='source')return;
    if(tool==='move'){
      let delta={x:(e.clientX-d.x)/scale,y:(e.clientY-d.y)/scale};
      const first=routes.find(r=>selected.includes(r.id));
      if(first){const a=pointAt(first.curve,0),target=snapAt({x:a.x+delta.x,y:a.y+delta.y},new Set(selected),a);delta={x:target.x-a.x,y:target.y-a.y};}
      onMove(delta);return;
    }
    const box=e.currentTarget.getBoundingClientRect(),x=(e.clientX-box.left-origin.x)/scale,y=(e.clientY-box.top-origin.y)/scale,tol=6/scale;
    if(tool==='line'){const p=snapAt({x,y},new Set(),draft);if(draft){if(Math.hypot(p.x-draft.x,p.y-draft.y)>1e-8)onDraw(draft,p);setDraft(undefined);}else setDraft(p);return;}
    const ctx=e.currentTarget.getContext('2d');if(!ctx)return;
    ctx.save();ctx.resetTransform();ctx.lineWidth=2*tol;
    const pickBox={x:x-tol,y:y-tol,width:2*tol,height:2*tol};
    const picked=[...authoredIndex.query(pickBox,noPlacements),...index.query(pickBox,noPlacements)].reverse().find(p=>ctx.isPointInStroke(getPath(p.shape),x,y)||(p.shape.paintingOp.includes('fill')&&ctx.isPointInPath(getPath(p.shape),x,y,p.shape.paintingOp.includes('even-odd')?'evenodd':'nonzero')));
    ctx.restore();onSelect(picked?.shape.id??'',e.shiftKey);
  }
  return <div className="flex min-w-0 flex-1 flex-col gap-1">
    <div className="flex flex-wrap gap-1 text-xs">
      {(['overlay','source','paths'] as const).map(v=><button key={v} className="rounded border px-2 py-1" aria-pressed={display===v} onClick={()=>setDisplay(v)}>{v}</button>)}
      <label><input type="checkbox" checked={showRemaining} onChange={e=>setShowRemaining(e.target.checked)}/> Other source paths</label>
      {(['select','move','pan','line'] as const).map(v=><button key={v} className="rounded border px-2 py-1" aria-pressed={tool===v} onClick={()=>{setTool(v);setDraft(undefined);}}>{v}</button>)}
      <label><input type="checkbox" checked={snap} onChange={e=>setSnap(e.target.checked)}/> Object snap</label>
      <button className="rounded border px-2 py-1" onClick={()=>setZoom(z=>Math.max(.25,z/1.25))}>−</button>
      <button className="rounded border px-2 py-1" onClick={()=>setZoom(z=>Math.min(20,z*1.25))}>+</button>
      <button className="rounded border px-2 py-1" onClick={()=>{setZoom(1);setPan({x:0,y:0});}}>Fit</button>
    </div>
    <div ref={host} className="relative min-h-[420px] flex-1 overflow-hidden border bg-white">
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" style={{touchAction:'none'}} aria-label="Engineering V3 drawing" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{drag.current=null;}}/>
    </div>
  </div>;
}
