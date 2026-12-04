import type {Point2D,AffineMatrix2D} from '../cad-geometry/types';
import {transformPoint} from '../cad-geometry/matrix';
import {transformEllipse} from '../engineering-canvas/analyticEllipse';
import {composePathTransform} from '../engineering-canvas/pathTransforms';
import type {PathSegment,Cubic} from '../engineering-canvas/curveIntersections';
import {pointAt,lerp,dist,sub} from './geometry';

export function transformCurve(curve:PathSegment,m:AffineMatrix2D):PathSegment{
  const p=(v:Point2D)=>transformPoint(v,m);
  if(curve.kind==='line')return {kind:'line',line:{a:p(curve.line.a),b:p(curve.line.b)}};
  if(curve.kind==='ellipse')return {kind:'ellipse',ellipse:transformEllipse(curve.ellipse,m)};
  const c=curve.cubic;
  return {kind:'cubic',cubic:{p0:p(c.p0),p1:p(c.p1),p2:p(c.p2),p3:p(c.p3)}};
}
export const rotationMatrix=(pivot:Point2D,degrees:number)=>composePathTransform(undefined,pivot,{type:'rotate',degrees});
/** Move endpoints with their adjacent handles. Analytic arcs use an endpoint similarity,
 * retaining their sweep; when the endpoints coincide translate instead of collapsing the arc.
 */
export function reshapeEndpoints(curve:PathSegment,a:Point2D,b:Point2D):PathSegment{
  const oldA=pointAt(curve,0),oldB=pointAt(curve,1);
  if(curve.kind==='line')return {kind:'line',line:{a,b}};
  const da=sub(a,oldA),db=sub(b,oldB);
  if(curve.kind==='cubic'){
    const c=curve.cubic;
    return {kind:'cubic',cubic:{p0:a,p1:{x:c.p1.x+da.x,y:c.p1.y+da.y},p2:{x:c.p2.x+db.x,y:c.p2.y+db.y},p3:b}};
  }
  const u=sub(oldB,oldA),v=sub(b,a),den=u.x*u.x+u.y*u.y;
  if(den<1e-12||dist(a,b)<1e-8)return transformCurve(curve,[1,0,0,1,da.x,da.y]);
  const x=(u.x*v.x+u.y*v.y)/den,y=(u.x*v.y-u.y*v.x)/den;
  return transformCurve(curve,[x,y,-y,x,a.x-x*oldA.x+y*oldA.y,a.y-y*oldA.x-x*oldA.y]);
}
function splitCubic(c:Cubic,t:number):[Cubic,Cubic]{
  const a=lerp(c.p0,c.p1,t),b=lerp(c.p1,c.p2,t),d=lerp(c.p2,c.p3,t);
  const e=lerp(a,b,t),f=lerp(b,d,t),g=lerp(e,f,t);
  return [{p0:c.p0,p1:a,p2:e,p3:g},{p0:g,p1:f,p2:d,p3:c.p3}];
}
export function splitCurve(s:PathSegment,t:number):[PathSegment,PathSegment]{
  if(s.kind==='line'){
    const q=pointAt(s,t);return [{kind:'line',line:{a:s.line.a,b:q}},{kind:'line',line:{a:q,b:s.line.b}}];
  }
  if(s.kind==='ellipse'){
    const e=s.ellipse;return [{kind:'ellipse',ellipse:{...e,sweep:e.sweep*t}},{kind:'ellipse',ellipse:{...e,start:e.start+e.sweep*t,sweep:e.sweep*(1-t)}}];
  }
  const [a,b]=splitCubic(s.cubic,t);return [{kind:'cubic',cubic:a},{kind:'cubic',cubic:b}];
}
