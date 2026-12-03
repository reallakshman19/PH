import { MAX_OFFSET_PT } from './cadProjectCodec';
import type { Point2D } from './types';

export const MIN_DRAG_PX = 4;

/** Pointer displacements are CSS pixels; project offsets remain PDF points. */
export function cadDragTarget(start:Point2D, end:Point2D, scale:number, offset:Point2D):Point2D|null {
  if (![start.x,start.y,end.x,end.y,scale,offset.x,offset.y].every(Number.isFinite)||scale<=0) return null;
  const dx=end.x-start.x,dy=end.y-start.y;
  if(Math.hypot(dx,dy)<MIN_DRAG_PX)return null;
  const target={x:offset.x+Math.round(dx/scale*100)/100,y:offset.y+Math.round(dy/scale*100)/100};
  if(Math.abs(target.x)>MAX_OFFSET_PT||Math.abs(target.y)>MAX_OFFSET_PT)return null;
  return target;
}
