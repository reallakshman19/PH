import type { Point2D } from '../cad-geometry/types';
import type { NativePathData } from './nativePaths';
import { parseNativePathData } from './nativePaths';
import { ellipseSubpath,parseAnalyticEllipse } from './analyticEllipse';

const sub=(a:Point2D,b:Point2D):Point2D=>({x:a.x-b.x,y:a.y-b.y});
const add=(a:Point2D,b:Point2D):Point2D=>({x:a.x+b.x,y:a.y+b.y});
const mul=(a:Point2D,n:number):Point2D=>({x:a.x*n,y:a.y*n});
const length=(a:Point2D)=>Math.hypot(a.x,a.y);
const distance=(a:Point2D,b:Point2D)=>length(sub(a,b));
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;
const cross=(a:Point2D,b:Point2D)=>a.x*b.y-a.y*b.x;
const normal=(u:Point2D):Point2D=>({x:-u.y,y:u.x});
function unit(v:Point2D):Point2D{
  const n=length(v);
  if(!(n>0&&Number.isFinite(n)))throw Error('Degenerate line segment.');
  return mul(v,1/n);
}
type Segment={a:Point2D;b:Point2D};
function polyline(data:NativePathData):{points:Point2D[];closed:boolean}{
  const s=data.subpaths[0];
  if(data.content||data.analytic||data.paintingOp!=='stroke'||data.dashArray?.some(n=>n>0)||data.subpaths.length!==1||
    !s||s.operations[0]?.type!=='move'||s.operations.some((op,i)=>i>0&&op.type!=='line'&&op.type!=='close'))
    throw Error('Select solid straight-line or polyline geometry.');
  const points=s.operations.flatMap(op=>op.type==='move'||op.type==='line'?[op.point]:[]);
  if(s.isClosed&&points.length>1&&distance(points[0],points[points.length-1])===0)points.pop();
  if(points.length<(s.isClosed?3:2))throw Error('Insufficient polyline vertices.');
  for(let i=1;i<points.length;i++)unit(sub(points[i],points[i-1]));
  if(s.isClosed)unit(sub(points[0],points[points.length-1]));
  return {points,closed:s.isClosed};
}
function makePolyline(data:NativePathData,points:Point2D[],closed=false):NativePathData{
  return parseNativePathData({...data,analytic:undefined,subpaths:[{operations:[
    {type:'move',point:points[0]},...points.slice(1).map(point=>({type:'line',point})),
    ...(closed?[{type:'close'}]:[]),
  ]}]});
}
function styleKey(data:NativePathData):string{
  return JSON.stringify([data.layerName??'',data.strokeColor??'#111',data.strokeWidth,
    data.strokeAlpha??1,data.lineCap??'butt',data.lineJoin??'miter',data.miterLimit??10]);
}
function sameStyle(a:NativePathData,b:NativePathData){
  if(styleKey(a)!==styleKey(b))throw Error('Select paths with matching stroke style and layer.');
}
function lineIntersection(a:Point2D,u:Point2D,b:Point2D,v:Point2D):Point2D|undefined{
  const d=cross(u,v);
  if(Math.abs(d)<1e-12)return undefined;
  return add(a,mul(u,cross(sub(b,a),v)/d));
}
/** Join open polylines at coincident endpoints only. No arbitrary bridges. */
export function joinNativePolylines(a:NativePathData,b:NativePathData,tolerance=1e-6):NativePathData{
  sameStyle(a,b);
  const p=polyline(a),q=polyline(b);
  if(p.closed||q.closed)throw Error('Join requires two open polylines.');
  if(!Number.isFinite(tolerance)||tolerance<0)throw Error('Invalid join tolerance.');
  const pairs=[{x:p.points,y:q.points},{x:p.points,y:[...q.points].reverse()},
    {x:[...p.points].reverse(),y:q.points},{x:[...p.points].reverse(),y:[...q.points].reverse()}];
  const matches=pairs.filter(({x,y})=>distance(x[x.length-1],y[0])<=tolerance);
  if(matches.length!==1)throw Error(matches.length?'Ambiguous shared endpoints; select a single corner.':'Endpoints do not meet.');
  const {x,y}=matches[0];
  return makePolyline(a,[...x,...y.slice(1)]);
}
/** Signed offset: positive is left normal (-dy,dx) in page coordinates. */
export function offsetNativePath(data:NativePathData,d:number):NativePathData{
  if(!Number.isFinite(d)||d===0)throw Error('Enter a finite nonzero offset.');
  if(data.content)throw Error('Offset requires geometric linework.');
  if(data.analytic){
    const e=data.analytic;
    if(data.paintingOp!=='stroke'||data.dashArray?.some(n=>n>0)||Math.abs(e.rx-e.ry)>1e-10*Math.max(e.rx,e.ry))
      throw Error('Exact radial offset supports solid circular geometry, not ellipses.');
    const r=e.rx-Math.sign(e.sweep)*d;
    if(!(r>0))throw Error('Offset would collapse the radius.');
    const analytic=parseAnalyticEllipse({...e,rx:r,ry:r});
    return {...data,analytic,subpaths:[ellipseSubpath(analytic)]};
  }
  const {points,closed}=polyline(data);
  const segments:Segment[]=[];
  for(let i=0;i<points.length-(closed?0:1);i++){
    const a=points[i],b=points[(i+1)%points.length],n=mul(normal(unit(sub(b,a))),d);
    segments.push({a:add(a,n),b:add(b,n)});
  }
  const vertex=(before:Segment,after:Segment)=>{
    const u=unit(sub(before.b,before.a)),v=unit(sub(after.b,after.a));
    const p=lineIntersection(before.a,u,after.a,v);
    if(!p){
      if(dot(u,v)>0&&distance(before.b,after.a)<=Math.max(1,Math.abs(d))*1e-8)return before.b;
      throw Error('Offset has a reversing or degenerate corner.');
    }
    if(distance(p,before.b)>Math.abs(d)*100)throw Error('Offset corner is too acute for a finite miter.');
    return p;
  };
  const result=closed?segments.map((s,i)=>vertex(segments[(i+segments.length-1)%segments.length],s)):
    [segments[0].a,...segments.slice(1).map((s,i)=>vertex(segments[i],s)),segments[segments.length-1].b];
  for(let i=0;i<segments.length;i++){
    const u=sub(segments[i].b,segments[i].a),v=sub(result[(i+1)%result.length],result[i]);
    if(dot(u,v)<=0)throw Error('Offset would collapse or reverse a segment.');
  }
  // Reject nonlocal self-crossing and overlapping segments rather than silently repair topology.
  for(let i=0;i<segments.length;i++)for(let j=i+2;j<segments.length;j++){
    if(closed&&i===0&&j===segments.length-1)continue;
    const a=result[i],b=result[(i+1)%result.length],c=result[j],e=result[(j+1)%result.length];
    const u=sub(b,a),v=sub(e,c),w=sub(c,a),det=cross(u,v);
    const scale=length(u)*length(v);
    if(Math.abs(det)<=scale*1e-12){
      if(Math.abs(cross(w,u))<=length(u)*1e-9){
        const t0=dot(w,u)/dot(u,u),t1=dot(sub(e,a),u)/dot(u,u);
        if(Math.max(Math.min(t0,t1),0)<=Math.min(Math.max(t0,t1),1))throw Error('Offset self-overlaps.');
      }
    }else{
      const t=cross(w,v)/det,s=cross(w,u)/det;
      if(t>=0&&t<=1&&s>=0&&s<=1)throw Error('Offset self-intersects.');
    }
  }
  return makePolyline(data,result,closed);
}
function sharedCorner(a:NativePathData,b:NativePathData){
  sameStyle(a,b);
  const p=polyline(a),q=polyline(b);
  if(p.closed||q.closed||p.points.length!==2||q.points.length!==2)throw Error('Select two straight lines sharing an endpoint.');
  const matches=[] as {corner:Point2D;outerA:Point2D;outerB:Point2D}[];
  for(let i=0;i<2;i++)for(let j=0;j<2;j++)if(distance(p.points[i],q.points[j])<=1e-6)
    matches.push({corner:p.points[i],outerA:p.points[1-i],outerB:q.points[1-j]});
  if(matches.length!==1)throw Error('Select two lines with one common endpoint.');
  const {corner,outerA,outerB}=matches[0],u=unit(sub(outerA,corner)),v=unit(sub(outerB,corner));
  const angle=Math.acos(Math.max(-1,Math.min(1,dot(u,v))));
  if(angle<1e-8||Math.PI-angle<1e-8)throw Error('Corner must be noncollinear.');
  return {corner,outerA,outerB,u,v,angle};
}
/** Equal-distance chamfer; two shortened lines plus an independent connector. */
export function chamferNativeLines(a:NativePathData,b:NativePathData,d:number):[NativePathData,NativePathData,NativePathData]{
  const {corner,outerA,outerB,u,v}=sharedCorner(a,b);
  if(!(d>0&&d<distance(corner,outerA)&&d<distance(corner,outerB)))throw Error('Chamfer distance must fit both lines.');
  const p=add(corner,mul(u,d)),q=add(corner,mul(v,d));
  return [makePolyline(a,[outerA,p]),makePolyline(b,[q,outerB]),makePolyline(a,[p,q])];
}
/** Exact tangent arc of specified radius at a shared corner. */
export function filletNativeLines(a:NativePathData,b:NativePathData,r:number):[NativePathData,NativePathData,NativePathData]{
  const {corner,outerA,outerB,u,v,angle}=sharedCorner(a,b);
  if(!(r>0&&Number.isFinite(r)))throw Error('Enter a positive radius.');
  const t=r/Math.tan(angle/2);
  if(!(t<distance(corner,outerA)&&t<distance(corner,outerB)))throw Error('Fillet radius must fit both lines.');
  const p=add(corner,mul(u,t)),q=add(corner,mul(v,t));
  const center=add(corner,mul(unit(add(u,v)),r/Math.sin(angle/2)));
  const start=Math.atan2(p.y-center.y,p.x-center.x);
  const sweep=-Math.sign(cross(u,v))*(Math.PI-angle);
  const analytic=parseAnalyticEllipse({center,rx:r,ry:r,rotation:0,start,sweep});
  return [makePolyline(a,[outerA,p]),makePolyline(b,[q,outerB]),{...a,analytic,subpaths:[ellipseSubpath(analytic)]}];
}
