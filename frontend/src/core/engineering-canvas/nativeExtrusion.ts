import type {Point2D,CadClosedLoop} from '../cad-geometry/types';
import type {SceneRect} from '../cad-geometry/sourceScene';
import {buildLoopFromPolygon} from '../cad-modeling/annotationLoops';
import {insidePlan} from '../scaled-plan/planCalibration';
import {ellipsePoint,TAU} from './analyticEllipse';
import {pathGeometryBounds} from './pathBounds';
import type {NativePathEntity} from './pathScene';

export const PROFILE_CHORD_ERROR_PT=.1;
const MAX_PROFILE_VERTICES=2048;
const near=(a:Point2D,b:Point2D)=>Math.hypot(a.x-b.x,a.y-b.y)<=1e-8;
const cross=(a:Point2D,b:Point2D,c:Point2D)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
function intersects(a:Point2D,b:Point2D,c:Point2D,d:Point2D):boolean{
  const orient=(p:Point2D,q:Point2D,r:Point2D)=>{
    const k=cross(p,q,r),eps=1e-10*Math.max(1,Math.hypot(q.x-p.x,q.y-p.y)*Math.hypot(r.x-p.x,r.y-p.y));
    return Math.abs(k)<=eps?0:Math.sign(k);
  };
  const on=(p:Point2D,q:Point2D,r:Point2D)=>r.x>=Math.min(p.x,q.x)-1e-8&&r.x<=Math.max(p.x,q.x)+1e-8&&
    r.y>=Math.min(p.y,q.y)-1e-8&&r.y<=Math.max(p.y,q.y)+1e-8;
  const u=orient(a,b,c),v=orient(a,b,d),w=orient(c,d,a),z=orient(c,d,b);
  return (u*v<0&&w*z<0)||(!u&&on(a,b,c))||(!v&&on(a,b,d))||(!w&&on(c,d,a))||(!z&&on(c,d,b));
}
function cleanPolygon(points:Point2D[]):Point2D[]{
  const pts=points.filter((p,i)=>i===0||!near(p,points[i-1]));
  if(pts.length>1&&near(pts[0],pts.at(-1)!))pts.pop();
  if(pts.length<3||pts.length>MAX_PROFILE_VERTICES)throw Error('Use a closed profile with 3–2048 vertices.');
  // Remove straight-through redundant vertices, but never remove a reversal.
  let changed=true;
  while(changed&&pts.length>=3){
    changed=false;
    for(let i=0;i<pts.length;i++){
      const a=pts[(i+pts.length-1)%pts.length],b=pts[i],c=pts[(i+1)%pts.length];
      if(Math.abs(cross(a,b,c))<=1e-10&&((b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y))>0){
        pts.splice(i,1);changed=true;break;
      }
    }
  }
  for(let i=0;i<pts.length;i++){
    const a=pts[i],b=pts[(i+1)%pts.length],prev=pts[(i+pts.length-1)%pts.length];
    if(Math.abs(cross(prev,a,b))<=1e-10&&((a.x-prev.x)*(b.x-a.x)+(a.y-prev.y)*(b.y-a.y))<=0)throw Error('Profile contains a reversing edge.');
    for(let j=i+2;j<pts.length;j++){
      if(i===0&&j===pts.length-1)continue;
      if(intersects(a,b,pts[j],pts[(j+1)%pts.length]))throw Error('Profile self-intersects or touches itself.');
    }
  }
  return pts;
}
/** Adapt current geometry to the existing extrusion kernel. No guessed gap closure,
 * holes, pipe thickness or physical depth; curve tessellation is for 3D only. */
export function nativeExtrusionProfile(entity:NativePathEntity,scope:SceneRect):{loop:CadClosedLoop;approximate:boolean}{
  const {renderShape:s,dx,dy}=entity;
  if(s.content||s.clips?.length||s.dashArray?.some(n=>n>0))throw Error('Select a complete, unclipped closed geometric profile.');
  const b=pathGeometryBounds(s);
  if(!b||!insidePlan({x:b.x+dx,y:b.y+dy},scope)||!insidePlan({x:b.x+b.width+dx,y:b.y+b.height+dy},scope))throw Error('Profile crosses the drawing area.');
  let points:Point2D[],approximate=false;
  if(s.analytic){
    const e=s.analytic;
    if(Math.abs(e.sweep)<TAU-1e-12)throw Error('An open arc is not a solid profile.');
    const radius=Math.max(e.rx,e.ry);
    const maxStep=2*Math.acos(Math.max(-1,1-PROFILE_CHORD_ERROR_PT/radius));
    const n=Math.max(16,Math.ceil(TAU/maxStep));
    if(n>MAX_PROFILE_VERTICES)throw Error('Profile needs finer tessellation than the current extrusion supports.');
    points=Array.from({length:n},(_,i)=>ellipsePoint(e,e.start+e.sweep*i/n));approximate=true;
  }else{
    const painted=s.subpaths.filter(p=>p.operations.some(op=>op.type!=='move'));
    if(painted.length!==1||!painted[0].isClosed)throw Error('Select one explicitly closed profile; compound paths and holes are not supported.');
    const ops=painted[0].operations;
    if(ops[0]?.type!=='move'||ops.some((op,i)=>i>0&&op.type!=='line'&&op.type!=='close'))throw Error('General Bézier profiles are not yet supported for extrusion.');
    points=ops.flatMap(op=>op.type==='move'||op.type==='line'?[op.point]:[]);
  }
  const loop=buildLoopFromPolygon('native-'+entity.shape.id,cleanPolygon(points.map(p=>({x:p.x+dx,y:p.y+dy}))));
  if(!loop)throw Error('Profile has no usable enclosed area.');
  return {loop:{...loop,edgeIds:[entity.shape.id]},approximate};
}
