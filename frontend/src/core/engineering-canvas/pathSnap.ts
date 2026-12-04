import type { Point2D } from '../cad-geometry/types';
import type { NativePathEntity } from './pathScene';
import { ellipsePoint, ellipseTangents, TAU } from './analyticEllipse';
import { pathSegments,segmentEnvelope,isolatedIntersections,type PathSegment } from './curveIntersections';
import { cubicPoint } from './pathBounds';

export interface PathSnap {
  point:Point2D;
  kind:'endpoint'|'midpoint'|'intersection'|'perpendicular'|'center'|'tangent';
  entityId:string;
  distance:number;
}

interface Segment {geometry:PathSegment;box:ReturnType<typeof segmentEnvelope>;entity:NativePathEntity}
const subtract=(a:Point2D,b:Point2D)=>({x:a.x-b.x,y:a.y-b.y});
const cross=(a:Point2D,b:Point2D)=>a.x*b.y-a.y*b.x;
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;

export function segmentIntersection(a:Point2D,b:Point2D,c:Point2D,d:Point2D):Point2D|undefined {
  const u=subtract(b,a),v=subtract(d,c),w=subtract(c,a);
  const det=cross(u,v),norm=Math.hypot(u.x,u.y)*Math.hypot(v.x,v.y);
  if(!norm||!Number.isFinite(det)||Math.abs(det)<=norm*1e-12)return undefined;
  const t=cross(w,v)/det,s=cross(w,u)/det;
  if(t<0||t>1||s<0||s>1)return undefined;
  return {x:a.x+t*u.x,y:a.y+t*u.y};
}

export function perpendicularFoot(a:Point2D,b:Point2D,origin:Point2D):Point2D|undefined {
  const u=subtract(b,a),den=dot(u,u);
  if(!(den>0&&Number.isFinite(den)))return undefined;
  const t=dot(subtract(origin,a),u)/den;
  if(t<0||t>1)return undefined;
  return {x:a.x+t*u.x,y:a.y+t*u.y};
}

const priority:Record<PathSnap['kind'],number>={endpoint:0,intersection:1,center:2,tangent:3,midpoint:4,perpendicular:5};

/** Native endpoints, parametric cubic midpoints and exact straight-segment constraints. */
export function snapPathPoint(
  target:Point2D,tolerance:number,entities:readonly NativePathEntity[],
  admitted?:(entity:NativePathEntity,point:Point2D)=>boolean,
  origin?:Point2D,
):PathSnap|undefined {
  if(!Number.isFinite(tolerance)||tolerance<0)return undefined;
  let best:PathSnap|undefined;
  const segments:Segment[]=[];
  const consider=(entity:NativePathEntity,point:Point2D,kind:PathSnap['kind'])=>{
    const distance=Math.hypot(point.x-target.x,point.y-target.y);
    if(distance>tolerance||!Number.isFinite(distance)||admitted&&!admitted(entity,point))return;
    if(!best||distance<best.distance-1e-9||
      Math.abs(distance-best.distance)<=1e-9&&priority[kind]<priority[best.kind])
      best={point,kind,distance,entityId:entity.shape.id};
  };
  for(const entity of entities){
    const {renderShape,dx,dy}=entity;
    if(renderShape.content)continue; // Text/image/table bounds are not engineering geometry.
    for(const geometry of pathSegments(renderShape,dx,dy)){
      const box=segmentEnvelope(geometry);
      if(box.x<=target.x+tolerance&&box.x+box.width>=target.x-tolerance&&box.y<=target.y+tolerance&&box.y+box.height>=target.y-tolerance)
        segments.push({geometry,box,entity});
    }
    const world=(p:Point2D)=>({x:p.x+dx,y:p.y+dy});
    const emit=(p:Point2D,kind:PathSnap['kind'])=>consider(entity,world(p),kind);
    const mid=(a:Point2D,b:Point2D)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
    const line=(a:Point2D,b:Point2D)=>{
      emit(mid(a,b),'midpoint');
      const p=world(a),q=world(b);
      if(origin){const foot=perpendicularFoot(p,q,origin);if(foot)consider(entity,foot,'perpendicular');}

    };
    if(renderShape.analytic){
      const e=renderShape.analytic;
      emit(e.center,'center');
      if(Math.abs(e.sweep)<TAU-1e-12){
        emit(ellipsePoint(e,e.start),'endpoint');
        emit(ellipsePoint(e,e.start+e.sweep),'endpoint');
      }
      emit(ellipsePoint(e,e.start+e.sweep/2),'midpoint');
      if(origin)for(const p of ellipseTangents(e,{x:origin.x-dx,y:origin.y-dy}))emit(p,'tangent');
      continue;
    }
    for(const sub of renderShape.subpaths){
      let current:Point2D|undefined,start:Point2D|undefined;
      for(const op of sub.operations){
        if(op.type==='move'){current=start=op.point;emit(current,'endpoint');}
        else if(op.type==='line'){
          if(current)line(current,op.point);
          current=op.point;emit(current,'endpoint');
        }else if(op.type==='curve'){
          if(current)emit(cubicPoint(current,op.p1,op.p2,op.p3,.5),'midpoint');
          current=op.p3;emit(current,'endpoint');
        }else if(current&&start){line(current,start);current=start;}
      }
    }
  }
  // Sweep nearby segment envelopes, then evaluate native curves rather than chords.
  segments.sort((a,b)=>a.box.x-b.box.x);
  for(let i=0;i<segments.length;i++){
    const a=segments[i],maxX=a.box.x+a.box.width;
    for(let j=i+1;j<segments.length;j++){
      const b=segments[j];
      if(b.box.x>maxX)break;
      if(a.box.y>b.box.y+b.box.height||b.box.y>a.box.y+a.box.height)continue;
      for(const p of isolatedIntersections(a.geometry,b.geometry)){
        if(!admitted||admitted(b.entity,p))consider(a.entity,p,'intersection');
      }
    }
  }
  return best;
}
