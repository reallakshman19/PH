import type { CadAnalyticEllipse,CadHarvestedPath,Point2D } from '../cad-geometry/types';
import { ellipseContainsAngle,ellipsePoint } from './analyticEllipse';
import { cubicPoint } from './pathBounds';
import { splitCubicBezier, cubicBezierDerivative, type CubicControlPoints } from '../cad-geometry/arcFitting';

export type Line={a:Point2D;b:Point2D};
export type Cubic=CubicControlPoints;
export type Intersection={point:Point2D;t:number};
const sub=(a:Point2D,b:Point2D)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;
const cross=(a:Point2D,b:Point2D)=>a.x*b.y-a.y*b.x;
const at=(l:Line,t:number)=>({x:l.a.x+(l.b.x-l.a.x)*t,y:l.a.y+(l.b.y-l.a.y)*t});
const EPS=1e-10;

function unique(values:number[]):number[]{
  return values.sort((a,b)=>a-b).filter((v,i,a)=>i===0||Math.abs(v-a[i-1])>EPS);
}
function evaluate(c:number[],t:number):number{
  return c.reduceRight((v,n)=>v*t+n,0);
}
/** Isolate polynomial roots by derivative extrema, retaining tangential roots. */
export function unitPolynomialRoots(coefficients:number[]):number[]{
  const scale=Math.max(...coefficients.map(Math.abs));
  if(!scale||!Number.isFinite(scale))return []; // Coincident curves have no isolated roots.
  const c=coefficients.map(v=>v/scale);
  while(c.length>1&&Math.abs(c[c.length-1])<1e-14)c.pop();
  if(c.length===1)return [];
  if(c.length===2){
    const t=-c[0]/c[1];
    return t>=-EPS&&t<=1+EPS?[Math.max(0,Math.min(1,t))]:[];
  }
  const cuts=unique([0,...unitPolynomialRoots(c.slice(1).map((v,i)=>v*(i+1))),1]);
  const roots=cuts.filter(t=>Math.abs(evaluate(c,t))<1e-12);
  for(let i=1;i<cuts.length;i++){
    let lo=cuts[i-1],hi=cuts[i],f=evaluate(c,lo);
    if(f*evaluate(c,hi)>=0||Math.abs(f)<1e-12||Math.abs(evaluate(c,hi))<1e-12)continue;
    for(let j=0;j<60;j++){
      const mid=(lo+hi)/2,g=evaluate(c,mid);
      if(g===0){lo=hi=mid;break;}
      if(f*g<0)hi=mid;else{lo=mid;f=g;}
    }
    roots.push((lo+hi)/2);
  }
  return unique(roots);
}
function lineParameter(l:Line,p:Point2D):number{
  const d=sub(l.b,l.a);return dot(sub(p,l.a),d)/dot(d,d);
}
function accept(t:number,finite:boolean):boolean{
  return Number.isFinite(t)&&(!finite||t>=-EPS&&t<=1+EPS);
}
export function lineLineHits(l:Line,r:Line,finite=true):Intersection[]{
  const u=sub(l.b,l.a),v=sub(r.b,r.a),w=sub(r.a,l.a),det=cross(u,v);
  const scale=Math.hypot(u.x,u.y)*Math.hypot(v.x,v.y);
  if(!scale||!Number.isFinite(det)||Math.abs(det)<=scale*1e-12)return [];
  const t=cross(w,v)/det,s=cross(w,u)/det;
  return accept(t,finite)&&accept(s,true)?[{t,point:at(l,t)}]:[];
}
export function lineCubicHits(l:Line,c:Cubic,finite=true):Intersection[]{
  const d=sub(l.b,l.a),n=Math.hypot(d.x,d.y);
  if(!n||!Number.isFinite(n))return [];
  const u={x:d.x/n,y:d.y/n};
  const [a,b,f,g]=[c.p0,c.p1,c.p2,c.p3].map(p=>cross(sub(p,l.a),u));
  const roots=unitPolynomialRoots([a,3*(b-a),3*(a-2*b+f),g-3*f+3*b-a]);
  return roots.map(v=>{const point=cubicPoint(c.p0,c.p1,c.p2,c.p3,v);return {point,t:lineParameter(l,point)};})
    .filter(h=>accept(h.t,finite));
}
function normalized(e:CadAnalyticEllipse,p:Point2D):Point2D{
  const d=sub(p,e.center),c=Math.cos(e.rotation),s=Math.sin(e.rotation);
  return {x:(c*d.x+s*d.y)/e.rx,y:(-s*d.x+c*d.y)/e.ry};
}
function onArc(e:CadAnalyticEllipse,p:Point2D):boolean{
  const q=normalized(e,p);return ellipseContainsAngle(e,Math.atan2(q.y,q.x));
}
export function lineEllipseHits(l:Line,e:CadAnalyticEllipse,finite=true):Intersection[]{
  const a=normalized(e,l.a),b=normalized(e,l.b),d=sub(b,a),A=dot(d,d);
  if(!(A>0&&Number.isFinite(A)))return [];
  const B=2*dot(a,d),C=dot(a,a)-1,disc=B*B-4*A*C;
  const roundoff=32*Number.EPSILON*(B*B+Math.abs(4*A*C));
  if(disc < -roundoff||!Number.isFinite(disc))return [];
  const root=Math.sqrt(Math.max(0,disc)),q=-.5*(B+(B<0?-root:root));
  const roots=unique(q===0?[-B/(2*A)]:[q/A,C/q]);
  return roots.filter(t=>accept(t,finite)).map(t=>({t,point:at(l,t)})).filter(h=>onArc(e,h.point));
}
/** Analytic circle/circle intersections including partial arcs and tangency. */
export function circleCircleHits(a:CadAnalyticEllipse,b:CadAnalyticEllipse):Point2D[]{
  if(Math.abs(a.rx-a.ry)>1e-12*a.rx||Math.abs(b.rx-b.ry)>1e-12*b.rx)return [];
  const v=sub(b.center,a.center),d=Math.hypot(v.x,v.y),r=a.rx,s=b.rx;
  if(!d||d>r+s||d<Math.abs(r-s))return [];
  const x=(d*d+r*r-s*s)/(2*d),h=Math.sqrt(Math.max(0,r*r-x*x));
  const ux=v.x/d,uy=v.y/d,p={x:a.center.x+x*ux,y:a.center.y+x*uy};
  const points=h===0?[p]:[{x:p.x-h*uy,y:p.y+h*ux},{x:p.x+h*uy,y:p.y-h*ux}];
  return points.filter(p=>onArc(a,p)&&onArc(b,p));
}
function squaredPolynomial(x:number[],y:number[]):number[]{
  const result=Array<number>(Math.max(x.length,y.length)*2-1).fill(0);
  for(const a of [x,y])for(let i=0;i<a.length;i++)for(let j=0;j<a.length;j++)result[i+j]+=a[i]*a[j];
  return result;
}
function cubicCoefficients(v:number[]):number[]{
  const [a,b,c,d]=v;return [a,3*(b-a),3*(a-2*b+c),d-3*c+3*b-a];
}
/** Solve the degree-six implicit ellipse equation on the cubic parameter. */
export function cubicEllipseHits(c:Cubic,e:CadAnalyticEllipse):Point2D[]{
  const p=[c.p0,c.p1,c.p2,c.p3].map(v=>normalized(e,v));
  const poly=squaredPolynomial(cubicCoefficients(p.map(v=>v.x)),cubicCoefficients(p.map(v=>v.y)));
  poly[0]-=1;
  return unitPolynomialRoots(poly).map(t=>cubicPoint(c.p0,c.p1,c.p2,c.p3,t))
    .filter(p=>onArc(e,p));
}
/** Two rational half-angle charts cover the full ellipse without an infinite parameter. */
export function ellipseEllipseHits(a:CadAnalyticEllipse,b:CadAnalyticEllipse):Point2D[]{
  if(Math.abs(a.rx-a.ry)<=1e-12*a.rx&&Math.abs(b.rx-b.ry)<=1e-12*b.rx)return circleCircleHits(a,b);
  const origin=normalized(b,a.center);
  const u=normalized(b,ellipsePoint(a,0)),v=normalized(b,ellipsePoint(a,Math.PI/2));
  const U=sub(u,origin),V=sub(v,origin);
  const result:Point2D[]=[];
  for(const sign of [1,-1]){
    // tan(t/2) = 2z-1, z in [0,1]. Denominator D = 1 + (2z-1)^2.
    const D=[2,-4,4],C=[0,4,-4],S=[-2,4,0];
    const x=D.map((n,i)=>origin.x*n+sign*(U.x*C[i]+V.x*S[i]));
    const y=D.map((n,i)=>origin.y*n+sign*(U.y*C[i]+V.y*S[i]));
    const poly=squaredPolynomial(x,y);
    for(let i=0;i<D.length;i++)for(let j=0;j<D.length;j++)poly[i+j]-=D[i]*D[j];
    // Coincident conics produce an identically zero polynomial, not isolated intersections.
    if(Math.max(...poly.map(Math.abs))<1e-12*Math.max(1,...x.map(n=>n*n),...y.map(n=>n*n)))continue;
    for(const z of unitPolynomialRoots(poly)){
      const t=2*Math.atan(2*z-1)+(sign<0?Math.PI:0);
      if(!ellipseContainsAngle(a,t))continue;
      const p=ellipsePoint(a,t),q=normalized(b,p);
      if(Math.abs(dot(q,q)-1)>1e-8||!onArc(b,p))continue;
      if(!result.some(r=>Math.hypot(r.x-p.x,r.y-p.y)<=1e-8*Math.max(1,a.rx,a.ry,b.rx,b.ry)))result.push(p);
    }
  }
  return result;
}
const cubicControls=(c:Cubic)=>[c.p0,c.p1,c.p2,c.p3];
const samePoint=(a:Point2D,b:Point2D)=>a.x===b.x&&a.y===b.y;
const reversedCubic=(c:Cubic):Cubic=>({p0:c.p3,p1:c.p2,p2:c.p1,p3:c.p0});
export interface CubicCoincidence {a:[number,number];b:[number,number]}
/** Exact identity/reversal, including a complete subcurve of another cubic.
 * Coincident intervals are deliberately separate from point intersections. */
export function cubicCoincidentInterval(a:Cubic,b:Cubic):CubicCoincidence|undefined{
  const equal=(u:Cubic,v:Cubic)=>cubicControls(u).every((p,i)=>samePoint(p,cubicControls(v)[i]));
  if(equal(a,b))return {a:[0,1],b:[0,1]};
  if(equal(a,reversedCubic(b)))return {a:[0,1],b:[1,0]};
  // Recover exact de Casteljau halves, a common result of the CAD Split tool.
  const [a0,a1]=splitCubicBezier(a,.5),[b0,b1]=splitCubicBezier(b,.5);
  for(const [part,interval] of [[a0,[0,.5]],[a1,[.5,1]]] as [Cubic,[number,number]][]){
    if(equal(part,b))return {a:interval,b:[0,1]};
    if(equal(part,reversedCubic(b)))return {a:interval,b:[1,0]};
  }
  for(const [part,interval] of [[b0,[0,.5]],[b1,[.5,1]]] as [Cubic,[number,number]][]){
    if(equal(part,a))return {a:[0,1],b:interval};
    if(equal(part,reversedCubic(a)))return {a:[1,0],b:interval};
  }
  return undefined;
}

/** A shared strictly monotone coordinate implies equal parameters at a
 * crossing. Solve the other coordinate polynomial, including double roots.
 * This avoids ill-conditioned Newton iterations at supported tangencies. */
function sharedParameterHits(a:Cubic,b:Cubic):Point2D[]|undefined{
  const ac=cubicControls(a);
  for(const candidate of [b,reversedCubic(b)]){
    const bc=cubicControls(candidate);
    for(const axis of ['x','y'] as const){
      const v=ac.map(p=>p[axis]);
      if(!v.every((n,i)=>n===bc[i][axis]))continue;
      const ascending=v[3]>v[0],descending=v[3]<v[0];
      if(!ascending&&!descending||!v.slice(1).every((n,i)=>ascending?n>=v[i]:n<=v[i]))continue;
      const other=axis==='x'?'y':'x';
      const diff=ac.map((p,i)=>p[other]-bc[i][other]);
      return unitPolynomialRoots(cubicCoefficients(diff)).map(t=>cubicPoint(a.p0,a.p1,a.p2,a.p3,t));
    }
  }
  return undefined;
}

/**
 * Isolate transverse cubic intersections using normalized control hulls.
 * Refine original curve parameters (not polyline chords). Unresolved
 * tangencies and coincident spans are not invented as isolated crossings.
 */
export function cubicCubicHits(a:Cubic,b:Cubic):Point2D[]{
  const points=(c:Cubic)=>[c.p0,c.p1,c.p2,c.p3];
  const all=[...points(a),...points(b)];
  if(!all.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))return [];
  if(cubicCoincidentInterval(a,b))return [];
  const origin=all[0],extent=Math.max(...all.map(p=>Math.max(Math.abs(p.x-origin.x),Math.abs(p.y-origin.y))));
  if(!(extent>0&&Number.isFinite(extent)))return [];
  const normalize=(c:Cubic):Cubic=>{
    const [p0,p1,p2,p3]=points(c).map(p=>({x:(p.x-origin.x)/extent,y:(p.y-origin.y)/extent}));
    return {p0,p1,p2,p3};
  };
  const A=normalize(a),B=normalize(b);
  const shared=sharedParameterHits(A,B);
  if(shared)return shared.map(p=>({x:origin.x+extent*p.x,y:origin.y+extent*p.y}));
  const same=(p:Point2D,q:Point2D)=>p.x===q.x&&p.y===q.y;
  if(points(A).every((p,i)=>same(p,points(B)[i]))||points(A).every((p,i)=>same(p,points(B)[3-i])))return [];
  const evalC=(c:Cubic,t:number)=>cubicPoint(c.p0,c.p1,c.p2,c.p3,t);
  const bounds=(c:Cubic)=>{
    const p=points(c),x=Math.min(...p.map(v=>v.x)),y=Math.min(...p.map(v=>v.y));
    const right=Math.max(...p.map(v=>v.x)),bottom=Math.max(...p.map(v=>v.y));
    return {x,y,right,bottom,size:Math.max(right-x,bottom-y)};
  };
  type Piece={c:Cubic;lo:number;hi:number;box:ReturnType<typeof bounds>};
  const piece=(c:Cubic,lo:number,hi:number):Piece=>({c,lo,hi,box:bounds(c)});
  const bisect=(p:Piece):[Piece,Piece]=>{
    const [left,right]=splitCubicBezier(p.c,.5),mid=(p.lo+p.hi)/2;
    return [piece(left,p.lo,mid),piece(right,mid,p.hi)];
  };
  const hullOverlap=(p:Piece,q:Piece)=>p.box.x<=q.box.right&&q.box.x<=p.box.right&&
    p.box.y<=q.box.bottom&&q.box.y<=p.box.bottom;
  const hits:{t:number;s:number;p:Point2D}[]=[];
  const add=(t:number,s:number)=>{
    const p=evalC(A,t),q=evalC(B,s);
    if(Math.hypot(p.x-q.x,p.y-q.y)>2e-12)return;
    if(hits.some(h=>Math.abs(h.t-t)<1e-7&&Math.abs(h.s-s)<1e-7))return;
    hits.push({t,s,p:{x:origin.x+extent*(p.x+q.x)/2,y:origin.y+extent*(p.y+q.y)/2}});
  };
  // Exact common endpoints are available even if the local derivatives are singular.
  for(const t of [0,1])for(const s of [0,1])if(same(evalC(A,t),evalC(B,s)))add(t,s);
  const refine=(p:Piece,q:Piece)=>{
    let t=(p.lo+p.hi)/2,s=(q.lo+q.hi)/2;
    for(let i=0;i<16;i++){
      const delta=sub(evalC(A,t),evalC(B,s)),u=cubicBezierDerivative(A,t),v=cubicBezierDerivative(B,s);
      const det=cross(u,v),scale=Math.hypot(u.x,u.y)*Math.hypot(v.x,v.y);
      if(!(scale>0&&Number.isFinite(det))||Math.abs(det)<=scale*1e-9)return;
      const dt=cross(delta,v)/det,ds=cross(delta,u)/det;
      t-=dt;s-=ds;
      if(!Number.isFinite(t)||!Number.isFinite(s)||t < -EPS||t > 1+EPS||s < -EPS||s > 1+EPS)return;
      t=Math.max(0,Math.min(1,t));s=Math.max(0,Math.min(1,s));
      if(Math.abs(dt)+Math.abs(ds)<1e-12)break;
    }
    if(t>=p.lo-1e-7&&t<=p.hi+1e-7&&s>=q.lo-1e-7&&s<=q.hi+1e-7)add(t,s);
  };
  const queue:[Piece,Piece][]=[[piece(A,0,1),piece(B,0,1)]];
  // Bound numerical work per pair; retain found crossings if a difficult
  // coincident/near-tangent pair exhausts the budget.
  for(let visited=0;queue.length&&visited<4096;visited++){
    const [p,q]=queue.pop()!;
    if(!hullOverlap(p,q))continue;
    if((p.hi-p.lo<=1e-5&&q.hi-q.lo<=1e-5)||Math.max(p.box.size,q.box.size)<1e-7){
      refine(p,q);continue;
    }
    if(p.box.size>=q.box.size&&p.hi-p.lo>1e-8||q.hi-q.lo<=1e-8){
      const [left,right]=bisect(p);queue.push([right,q],[left,q]);
    }else{
      const [left,right]=bisect(q);queue.push([p,right],[p,left]);
    }
  }
  return hits.sort((u,v)=>u.t-v.t||u.s-v.s).map(h=>h.p);
}
export type PathSegment={kind:'line';line:Line}|{kind:'cubic';cubic:Cubic}|{kind:'ellipse';ellipse:CadAnalyticEllipse};
export function pathSegments(path:Pick<CadHarvestedPath,'subpaths'|'analytic'>,dx=0,dy=0):PathSegment[]{
  if(path.analytic)return [{kind:'ellipse',ellipse:{...path.analytic,center:{x:path.analytic.center.x+dx,y:path.analytic.center.y+dy}}}];
  const world=(p:Point2D)=>({x:p.x+dx,y:p.y+dy});
  const result:PathSegment[]=[];
  for(const s of path.subpaths){
    let current:Point2D|undefined,start:Point2D|undefined;
    for(const op of s.operations){
      if(op.type==='move')current=start=world(op.point);
      else if(op.type==='line'){
        const b=world(op.point);if(current)result.push({kind:'line',line:{a:current,b}});current=b;
      }else if(op.type==='curve'){
        const p3=world(op.p3);if(current)result.push({kind:'cubic',cubic:{p0:current,p1:world(op.p1),p2:world(op.p2),p3}});current=p3;
      }else if(current&&start){result.push({kind:'line',line:{a:current,b:start}});current=start;}
    }
  }
  return result;
}
export function lineSegmentHits(l:Line,s:PathSegment,finite=true):Intersection[]{
  if(s.kind==='line')return lineLineHits(l,s.line,finite);
  if(s.kind==='cubic')return lineCubicHits(l,s.cubic,finite);
  return lineEllipseHits(l,s.ellipse,finite);
}
export function isolatedIntersections(a:PathSegment,b:PathSegment):Point2D[]{
  if(a.kind==='line')return lineSegmentHits(a.line,b).map(h=>h.point);
  if(b.kind==='line')return lineSegmentHits(b.line,a).map(h=>h.point);
  if(a.kind==='ellipse'&&b.kind==='ellipse')return ellipseEllipseHits(a.ellipse,b.ellipse);
  if(a.kind==='cubic'&&b.kind==='ellipse')return cubicEllipseHits(a.cubic,b.ellipse);
  if(a.kind==='ellipse'&&b.kind==='cubic')return cubicEllipseHits(b.cubic,a.ellipse);
  if(a.kind==='cubic'&&b.kind==='cubic')return cubicCubicHits(a.cubic,b.cubic);
  return [];
}
export function segmentEnvelope(s:PathSegment):{x:number;y:number;width:number;height:number}{
  if(s.kind==='ellipse'){
    const e=s.ellipse,r=Math.max(e.rx,e.ry);return {x:e.center.x-r,y:e.center.y-r,width:2*r,height:2*r};
  }
  const ps=s.kind==='line'?[s.line.a,s.line.b]:[s.cubic.p0,s.cubic.p1,s.cubic.p2,s.cubic.p3];
  const x=Math.min(...ps.map(p=>p.x)),y=Math.min(...ps.map(p=>p.y));
  return {x,y,width:Math.max(...ps.map(p=>p.x))-x,height:Math.max(...ps.map(p=>p.y))-y};
}
