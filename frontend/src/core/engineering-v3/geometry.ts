import type {Point2D,CadPathClip} from '../cad-geometry/types';
import {evaluateCubicBezier} from '../cad-geometry/arcFitting';
import {clipOutline} from '../scaled-plan/straightCenterline';
import {pathSegments,unitPolynomialRoots,lineEllipseHits,type PathSegment,type Cubic} from '../engineering-canvas/curveIntersections';
import {ellipsePoint} from '../engineering-canvas/analyticEllipse';
import type {AcquiredRegion,Box,CurvePiece,RegionProfile} from './contracts';

export const sub=(a:Point2D,b:Point2D):Point2D=>({x:a.x-b.x,y:a.y-b.y});
export const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;
export const dist=(a:Point2D,b:Point2D)=>Math.hypot(a.x-b.x,a.y-b.y);
export const lerp=(a:Point2D,b:Point2D,t:number):Point2D=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
export const inside=(p:Point2D,b:Box)=>p.x>=b.x-1e-8&&p.x<=b.x+b.width+1e-8&&p.y>=b.y-1e-8&&p.y<=b.y+b.height+1e-8;
export function pointAt(s:PathSegment,t:number):Point2D{
  if(s.kind==='line')return lerp(s.line.a,s.line.b,t);
  if(s.kind==='ellipse')return ellipsePoint(s.ellipse,s.ellipse.start+s.ellipse.sweep*t);
  const c=s.cubic;return evaluateCubicBezier(c.p0,c.p1,c.p2,c.p3,t);
}
function split(c:Cubic,t:number):[Cubic,Cubic]{
  const a=lerp(c.p0,c.p1,t),b=lerp(c.p1,c.p2,t),d=lerp(c.p2,c.p3,t);
  const e=lerp(a,b,t),f=lerp(b,d,t),g=lerp(e,f,t);
  return [{p0:c.p0,p1:a,p2:e,p3:g},{p0:g,p1:f,p2:d,p3:c.p3}];
}
function slice(c:Cubic,lo:number,hi:number):Cubic{
  const left=split(c,hi)[0];return lo===0?left:split(left,lo/hi)[1];
}
/** Rectangular clipping of line, cubic and analytic ellipse primitives. */
export function clipCurve(s:PathSegment,box:Box):PathSegment[]{
  if(s.kind==='line'){const p=clipOutline([s.line.a,s.line.b],box);return p?[{kind:'line',line:{a:p[0],b:p[1]}}]:[];}
  if(s.kind==='ellipse'){
    const e=s.ellipse;if(Math.abs(e.sweep)<1e-10)return [];
    const corners=[{x:box.x,y:box.y},{x:box.x+box.width,y:box.y},{x:box.x+box.width,y:box.y+box.height},{x:box.x,y:box.y+box.height}];
    const cuts=[0,1],tau=2*Math.PI,mod=(x:number)=>(x%tau+tau)%tau;
    for(let i=0;i<4;i++)for(const hit of lineEllipseHits({a:corners[i],b:corners[(i+1)%4]},e)){
      const d=sub(hit.point,e.center),c=Math.cos(e.rotation),q=Math.sin(e.rotation);
      const angle=Math.atan2((-q*d.x+c*d.y)/e.ry,(c*d.x+q*d.y)/e.rx);
      const t=mod((angle-e.start)*Math.sign(e.sweep))/Math.abs(e.sweep);
      if(t>1e-9&&t<1-1e-9)cuts.push(t);
    }
    cuts.sort((a,b)=>a-b);
    return cuts.slice(1).flatMap((hi,i)=>{
      const lo=cuts[i];
      return hi-lo>1e-9&&inside(pointAt(s,(lo+hi)/2),box)?[{kind:'ellipse' as const,ellipse:{...e,start:e.start+e.sweep*lo,sweep:e.sweep*(hi-lo)}}]:[];
    });
  }
  const c=s.cubic,cuts=[0,1];
  for(const axis of ['x','y'] as const){
    const p=[c.p0[axis],c.p1[axis],c.p2[axis],c.p3[axis]];
    const coeff=[p[0],3*(p[1]-p[0]),3*(p[2]-2*p[1]+p[0]),p[3]-3*p[2]+3*p[1]-p[0]];
    for(const edge of axis==='x'?[box.x,box.x+box.width]:[box.y,box.y+box.height])
      cuts.push(...unitPolynomialRoots([coeff[0]-edge,...coeff.slice(1)]));
  }
  const sorted=[...new Set(cuts)].sort((a,b)=>a-b),result:PathSegment[]=[];
  for(let i=1;i<sorted.length;i++){
    const lo=sorted[i-1],hi=sorted[i];
    if(hi-lo>1e-9&&inside(pointAt(s,(lo+hi)/2),box))result.push({kind:'cubic',cubic:slice(c,lo,hi)});
  }
  return result;
}
/** A source clip is retained on the native path; do not derive untrimmed engineering lengths from it. */
function hasSourceClip(clips:readonly CadPathClip[]|undefined):boolean{return Boolean(clips?.length);}
export function extractPieces(scene:AcquiredRegion,profile:RegionProfile):CurvePiece[]{
  const result:CurvePiece[]=[];
  for(const path of scene.paths){
    if(path.content||path.paintingOp==='clip-only'||profile.layers&&!profile.layers.includes(path.layerName??''))continue;
    const segments=pathSegments(path);
    segments.forEach((curve,i)=>clipCurve(curve,scene.input.region.rect).forEach((part,j)=>{
      if(part.kind==='line'&&dist(part.line.a,part.line.b)<1e-8)return;
      result.push({id:path.id+'/'+i+'/'+j,pathId:path.id,curve:part,layer:path.layerName,
        strokeWidth:path.strokeWidth,style:JSON.stringify([path.layerName,path.strokeColor,path.dashArray,path.strokeWidth]),
        paint:path.paintingOp,closed:path.subpaths.some(p=>p.isClosed),dashed:Boolean(path.dashArray?.some(n=>n>0)),clipped:hasSourceClip(path.clips)});
    }));
  }
  return result;
}
export function curveLength(s:PathSegment):number{
  if(s.kind==='line')return dist(s.line.a,s.line.b);
  let n=0,p=pointAt(s,0);
  for(let i=1;i<=32;i++){const q=pointAt(s,i/32);n+=dist(p,q);p=q;}
  return n;
}
export function reverse(s:PathSegment):PathSegment{
  if(s.kind==='line')return {kind:'line',line:{a:s.line.b,b:s.line.a}};
  if(s.kind==='ellipse')return {kind:'ellipse',ellipse:{...s.ellipse,start:s.ellipse.start+s.ellipse.sweep,sweep:-s.ellipse.sweep}};
  const c=s.cubic;return {kind:'cubic',cubic:{p0:c.p3,p1:c.p2,p2:c.p1,p3:c.p0}};
}
