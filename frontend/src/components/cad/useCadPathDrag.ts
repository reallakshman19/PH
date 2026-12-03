import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { cadDragTarget } from '@/core/cad-geometry/cadPathDrag';
import type { Point2D } from '@/core/cad-geometry/types';
import type { CadMoveSource } from './useCadPathEditor';

type CanvasPointer=PointerEvent<HTMLCanvasElement>;
type Move={source:CadMoveSource; path:Path2D; strokeWidth:number};
type Active=Move&{pointerId:number; element:HTMLCanvasElement; start:Point2D; scale:number};
type Ghost=Move&{dx:number;dy:number};

export function useCadPathDrag(
  enabled:boolean, scale:number, viewX:number, viewY:number,
  capture:(e:CanvasPointer)=>Move|null,
  canRelease:(e:CanvasPointer)=>boolean,
  commit:(source:CadMoveSource,x:number,y:number)=>void,
) {
  const gesture=useRef<Active|null>(null);
  const suppressClick=useRef(false);
  const [ghost,setGhost]=useState<Ghost|null>(null);
  const cancel=useCallback(()=>{
    const old=gesture.current;
    if(!old)return false;
    gesture.current=null;
    setGhost(null);
    if(old.element.hasPointerCapture(old.pointerId))old.element.releasePointerCapture(old.pointerId);
    return true;
  },[]);

  // A camera/layout change invalidates the pointer-to-page transform.
  useLayoutEffect(()=>{cancel();},[cancel,enabled,scale,viewX,viewY]);
  useEffect(()=>{
    if(!enabled)return;
    window.addEventListener('blur',cancel);
    return ()=>window.removeEventListener('blur',cancel);
  },[cancel,enabled]);

  function down(e:CanvasPointer){
    if(gesture.current){if(e.pointerId!==gesture.current.pointerId)cancel();return;}
    if(!enabled||e.button!==0||!e.isPrimary)return;
    const move=capture(e);
    if(!move)return;
    suppressClick.current=true;
    e.currentTarget.focus({preventScroll:true});
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current={...move,start:{x:e.clientX,y:e.clientY},scale,element:e.currentTarget,pointerId:e.pointerId};
  }
  function target(e:CanvasPointer,item:Active){
    return cadDragTarget(item.start,{x:e.clientX,y:e.clientY},item.scale,item.source.offset);
  }
  function move(e:CanvasPointer){
    const item=gesture.current;
    if(!item||item.pointerId!==e.pointerId)return;
    const end=target(e,item);
    setGhost(end&&canRelease(e)?{...item,dx:end.x-item.source.offset.x,dy:end.y-item.source.offset.y}:null);
  }
  function up(e:CanvasPointer){
    const item=gesture.current;
    if(!item||item.pointerId!==e.pointerId)return;
    const end=enabled&&canRelease(e)?target(e,item):null;
    cancel();
    if(end)commit(item.source,end.x,end.y);
  }
  function abort(e:CanvasPointer){
    if(gesture.current?.pointerId===e.pointerId)cancel();
  }

  return {ghost,cancel,canPick:()=>!suppressClick.current,allowNextPick:()=>{suppressClick.current=false;},handlers:{onPointerDown:down,onPointerMove:move,onPointerUp:up,onPointerCancel:abort,onLostPointerCapture:abort}};
}
