import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { fitCadSelection } from '@/core/cad-geometry/cadSelectionNavigation';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';

type Point = { x:number; y:number };
type Mode = 'page'|'region';
type Viewport = { zoom:number; mode:Mode; origin:Point };
type Pinch = { distance:number; zoom:number; anchor:Point };
export type SourceDisplay = 'source'|'overlay'|'paths'|'schematic'|'plan';
const start = {x:0,y:0};
const cameraCache = new WeakMap<object,Viewport>();
const displayCache = new WeakMap<object,{display:SourceDisplay;layer:string}>();
const between=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const pinnedZoom=(n:number)=>Math.max(1,Math.min(8,n));

export function useSourceCadViewport(preview:SourceScenePreview,cameraKey:object=preview,startEditing=false) {
  const initial=cameraCache.get(cameraKey);
  const [zoom,setZoom]=useState(initial?.zoom??1);
  const [mode,setMode]=useState<Mode>(initial?.mode??'region');
  const [hand,setHand]=useState(false);
  const [display,setDisplay]=useState<SourceDisplay>(displayCache.get(cameraKey)?.display??(preview.standalone?'paths':startEditing?'overlay':'source'));
  const [layer,setLayer]=useState(displayCache.get(cameraKey)?.layer??preview.layer??'');
  const [bounds,setBounds]=useState({width:0,height:0});
  const [offset,setOffset]=useState<Point>(start);
  const host=useRef<HTMLDivElement>(null);
  const pending=useRef<Point|null>(initial?.origin??null);
  const pointers=useRef(new Map<number,Point>());
  const pinch=useRef<Pinch|null>(null);
  const ignoreClick=useRef(false);
  const panning=useRef(false);
  const scrollFrame=useRef<number|null>(null);
  const scrollCommit=useRef<()=>void>(()=>{});
  const {scene}=preview;
  const extent=useMemo(()=>mode==='page'?{x:0,y:0,width:scene.width,height:scene.height}:scene.region,[mode,scene]);
  const scale=Math.max(.01,Math.min(bounds.width/extent.width,bounds.height/extent.height))*zoom;
  const visible=useMemo(()=>({x:extent.x+offset.x/scale,y:extent.y+offset.y/scale,width:bounds.width/scale,height:bounds.height/scale}),[extent,offset,bounds,scale]);

  useLayoutEffect(()=>{
    const el=host.current;
    if(!el)return;
    const measure=()=>setBounds(prev=>prev.width===el.clientWidth&&prev.height===el.clientHeight?prev:{width:el.clientWidth,height:el.clientHeight});
    measure();
    const observer=new ResizeObserver(measure);observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{displayCache.set(cameraKey,{display,layer});},[cameraKey,display,layer]);
  useLayoutEffect(()=>{
    const el=host.current;
    if(!el||!bounds.width||!bounds.height)return;
    if(pending.current){
      el.scrollLeft=pending.current.x*scale;
      el.scrollTop=pending.current.y*scale;
      pending.current=null;
    }
    const off={x:el.scrollLeft,y:el.scrollTop};
    setOffset(prev=>prev.x===off.x&&prev.y===off.y?prev:off);
    cameraCache.set(cameraKey,{zoom,mode,origin:{x:off.x/scale,y:off.y/scale}});
  },[bounds,mode,cameraKey,scale,zoom]);

  function syncScroll(){
    const el=host.current;
    if(!el||!bounds.width||!bounds.height)return;
    const off={x:el.scrollLeft,y:el.scrollTop};
    setOffset(prev=>prev.x===off.x&&prev.y===off.y?prev:off);
    cameraCache.set(cameraKey,{zoom,mode,origin:{x:off.x/scale,y:off.y/scale}});
  }
  useLayoutEffect(()=>{scrollCommit.current=syncScroll;});
  useLayoutEffect(()=>()=>{if(scrollFrame.current!==null)cancelAnimationFrame(scrollFrame.current);},[]);
  function scheduleScroll(){
    if(scrollFrame.current!==null)return;
    scrollFrame.current=requestAnimationFrame(()=>{scrollFrame.current=null;scrollCommit.current();});
  }
  function zoomAt(next:number,focus:Point,anchor:Point){
    const value=pinnedZoom(next),el=host.current;
    if(!el)return;
    const newScale=scale*value/zoom;
    const origin={x:anchor.x-focus.x/newScale,y:anchor.y-focus.y/newScale};
    if(value===zoom){
      el.scrollLeft=origin.x*newScale;
      el.scrollTop=origin.y*newScale;
      syncScroll();
    }else{
      pending.current=origin;
      setZoom(value);
    }
  }
  function zoomTo(next:number){
    const el=host.current;
    if(!el)return;
    const focus={x:bounds.width/2,y:bounds.height/2};
    zoomAt(next,focus,{x:(el.scrollLeft+focus.x)/scale,y:(el.scrollTop+focus.y)/scale});
  }
  function fit(next:Mode){
    const el=host.current;
    if(next===mode&&zoom===1&&el){
      el.scrollLeft=el.scrollTop=0;syncScroll();return;
    }
    pending.current=start;setMode(next);setZoom(1);
  }
  function fitSelection(target:SceneRect){
    const fit=fitCadSelection(target,extent,bounds,scale/zoom);
    if(fit)zoomAt(fit.zoom,fit.focus,fit.anchor);
  }
  function local(e:PointerEvent<HTMLCanvasElement>):Point{
    const rect=e.currentTarget.getBoundingClientRect();
    return {x:e.clientX-rect.left,y:e.clientY-rect.top};
  }
  function down(e:PointerEvent<HTMLCanvasElement>){
    if(e.button!==0)return;
    if(pointers.current.size===0){ignoreClick.current=false;panning.current=false;}
    if(!hand&&e.pointerType!=='touch')return;
    if(pointers.current.size>=2)return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
    const el=host.current;
    if(pointers.current.size===2&&el){
      const [a,b]=[...pointers.current.values()];
      const mid=between(a,b),at=local(e),focus={x:mid.x-e.clientX+at.x,y:mid.y-e.clientY+at.y};
      pinch.current={distance:Math.max(1,dist(a,b)),zoom,anchor:{x:(el.scrollLeft+focus.x)/scale,y:(el.scrollTop+focus.y)/scale}};
      ignoreClick.current=true;
    }
  }
  function move(e:PointerEvent<HTMLCanvasElement>){
    const prev=pointers.current.get(e.pointerId),el=host.current;
    if(!el||!prev)return;
    const at={x:e.clientX,y:e.clientY};
    if(pinch.current&&pointers.current.size===2){
      pointers.current.set(e.pointerId,at);
      const [a,b]=[...pointers.current.values()];
      const mid=between(a,b),p=local(e);
      const g=pinch.current;
      zoomAt(g.zoom*dist(a,b)/g.distance,{x:mid.x-e.clientX+p.x,y:mid.y-e.clientY+p.y},g.anchor);
    }else if(hand&&(panning.current||dist(prev,at)>=3)){
      panning.current=ignoreClick.current=true;
      pointers.current.set(e.pointerId,at);
      el.scrollLeft+=prev.x-at.x;el.scrollTop+=prev.y-at.y;
      scheduleScroll();
    }else if(e.pointerType==='touch'&&dist(prev,at)>=3){
      // A moved touch in Select is not a click, even before a second finger arrives.
      ignoreClick.current=true;pointers.current.set(e.pointerId,at);
    }
  }
  function end(e:PointerEvent<HTMLCanvasElement>){
    if(!pointers.current.delete(e.pointerId))return;
    if(pinch.current){
      pinch.current=null;
      // The remaining finger is still part of the cancelled click.
      ignoreClick.current=true;
    }
  }
  function cancelGesture(){
    if(!pointers.current.size)return false;
    pointers.current.clear();pinch.current=null;panning.current=false;ignoreClick.current=true;
    return true;
  }
  return {
    zoom,mode,hand,setHand,display,setDisplay,layer,setLayer,bounds,offset,extent,scale,visible,host,
    zoomTo,fit,fitSelection,cancelGesture,syncScroll:scheduleScroll,
    canPick:()=>!hand&&!ignoreClick.current,
    handlers:{onPointerDown:down,onPointerMove:move,onPointerUp:end,onPointerCancel:end,onLostPointerCapture:end},
  };
}
