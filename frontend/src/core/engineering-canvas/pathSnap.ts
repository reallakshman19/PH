import type { Point2D } from '../cad-geometry/types';
import type { NativePathEntity } from './pathScene';
import { cubicPoint } from './pathBounds';

export interface PathSnap {
  point:Point2D;
  kind:'endpoint'|'midpoint';
  entityId:string;
  distance:number;
}

/** Exact line midpoints and cubic t=0.5; native curve controls remain unchanged. */
export function snapPathPoint(
  target:Point2D,tolerance:number,entities:readonly NativePathEntity[],
  admitted?:(entity:NativePathEntity,point:Point2D)=>boolean,
):PathSnap|undefined {
  if(!Number.isFinite(tolerance)||tolerance<0)return undefined;
  let best:PathSnap|undefined;
  for(const entity of entities){
    const {renderShape,dx,dy}=entity;
    const consider=(p:Point2D,kind:PathSnap['kind'])=>{
      const point={x:p.x+dx,y:p.y+dy};
      const distance=Math.hypot(point.x-target.x,point.y-target.y);
      if(distance>tolerance||!Number.isFinite(distance)||admitted&&!admitted(entity,point))return;
      if(!best||distance<best.distance-1e-9||
        Math.abs(distance-best.distance)<=1e-9&&kind==='endpoint'&&best.kind==='midpoint')
        best={point,kind,distance,entityId:entity.shape.id};
    };
    const mid=(a:Point2D,b:Point2D)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
    for(const sub of renderShape.subpaths){
      let current:Point2D|undefined,start:Point2D|undefined;
      for(const op of sub.operations){
        if(op.type==='move'){current=start=op.point;consider(current,'endpoint');}
        else if(op.type==='line'){
          if(current)consider(mid(current,op.point),'midpoint');
          current=op.point;consider(current,'endpoint');
        }else if(op.type==='curve'){
          if(current)consider(cubicPoint(current,op.p1,op.p2,op.p3,.5),'midpoint');
          current=op.p3;consider(current,'endpoint');
        }else if(current&&start){consider(mid(current,start),'midpoint');current=start;}
      }
    }
  }
  return best;
}
