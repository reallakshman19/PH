import type {Point2D,CadPathClip} from '../cad-geometry/types';
import {evaluateCubicBezier} from '../cad-geometry/arcFitting';
import {clipOutline} from '../scaled-plan/straightCenterline';
import {pathSegments,unitPolynomialRoots,lineEllipseHits,type PathSegment,type Cubic} from '../engineering-canvas/curveIntersections';
import {ellipsePoint} from '../engineering-canvas/analyticEllipse';
import type {AcquiredRegion,Box,CurvePiece,RegionProfile,SourceInterval} from './contracts';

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
interface ParamPiece{segment:PathSegment;t0:number;t1:number}
function splitCurveWithRanges(s:PathSegment,box:Box,keepInside:boolean):ParamPiece[]{
  const keep=(p:Point2D)=>keepInside?inside(p,box):!inside(p,box);
  if(s.kind==='line'){
    const {a,b}=s.line,dx=b.x-a.x,dy=b.y-a.y;
    if(Math.hypot(dx,dy)<1e-8)return keep(a)?[{segment:s,t0:0,t1:1}]:[];
    const cuts=[0,1];
    for(const edge of [box.x,box.x+box.width])if(Math.abs(dx)>1e-12){
      const t=(edge-a.x)/dx;if(t>1e-9&&t<1-1e-9)cuts.push(t);
    }
    for(const edge of [box.y,box.y+box.height])if(Math.abs(dy)>1e-12){
      const t=(edge-a.y)/dy;if(t>1e-9&&t<1-1e-9)cuts.push(t);
    }
    const sorted=[...new Set(cuts)].sort((u,v)=>u-v),out:ParamPiece[]=[];
    for(let i=1;i<sorted.length;i++){
      const lo=sorted[i-1],hi=sorted[i];
      if(hi-lo>1e-9&&keep(pointAt(s,(lo+hi)/2))){
        const pa=lerp(a,b,lo),pb=lerp(a,b,hi);
        if(dist(pa,pb)>=1e-8)out.push({segment:{kind:'line',line:{a:pa,b:pb}},t0:lo,t1:hi});
      }
    }
    return out;
  }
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
    const sorted=[...new Set(cuts)].sort((a,b)=>a-b);
    return sorted.slice(1).flatMap((hi,i)=>{
      const lo=sorted[i];
      return hi-lo>1e-9&&keep(pointAt(s,(lo+hi)/2))?[{segment:{kind:'ellipse' as const,ellipse:{...e,start:e.start+e.sweep*lo,sweep:e.sweep*(hi-lo)}},t0:lo,t1:hi}]:[];
    });
  }
  const c=s.cubic,cuts=[0,1];
  for(const axis of ['x','y'] as const){
    const p=[c.p0[axis],c.p1[axis],c.p2[axis],c.p3[axis]];
    const coeff=[p[0],3*(p[1]-p[0]),3*(p[2]-2*p[1]+p[0]),p[3]-3*p[2]+3*p[1]-p[0]];
    for(const edge of axis==='x'?[box.x,box.x+box.width]:[box.y,box.y+box.height])
      cuts.push(...unitPolynomialRoots([coeff[0]-edge,...coeff.slice(1)]));
  }
  const sorted=[...new Set(cuts)].sort((a,b)=>a-b),result:ParamPiece[]=[];
  for(let i=1;i<sorted.length;i++){
    const lo=sorted[i-1],hi=sorted[i];
    if(hi-lo>1e-9&&keep(pointAt(s,(lo+hi)/2)))result.push({segment:{kind:'cubic',cubic:slice(c,lo,hi)},t0:lo,t1:hi});
  }
  return result;
}
function splitCurveAtBoxEdges(s:PathSegment,box:Box,keepInside:boolean):PathSegment[]{
  return splitCurveWithRanges(s,box,keepInside).map(p=>p.segment);
}
/** Rectangular clipping of line, cubic and analytic ellipse primitives. */
export function clipCurve(s:PathSegment,box:Box):PathSegment[]{
  if(s.kind==='line'){const p=clipOutline([s.line.a,s.line.b],box);return p?[{kind:'line',line:{a:p[0],b:p[1]}}]:[];}
  return splitCurveAtBoxEdges(s,box,true);
}
/** Subtract an exclusion rectangle while retaining eligible curve portions. */
export function excludeBoxFromCurve(s:PathSegment,box:Box):PathSegment[]{
  return splitCurveAtBoxEdges(s,box,false);
}
export function excludeBoxesFromCurve(s:PathSegment,boxes:readonly Box[]|undefined):PathSegment[]{
  if(!boxes?.length)return [s];
  let current:PathSegment[]=[s];
  for(const box of boxes){
    current=current.flatMap(part=>excludeBoxFromCurve(part,box));
    if(!current.length)break;
  }
  return current;
}
export function mergeIntervals(intervals:readonly SourceInterval[],eps=1e-6):SourceInterval[]{
  const byKey=new Map<string,SourceInterval[]>();
  for(const iv of intervals){
    const lo=Math.min(iv.t0,iv.t1),hi=Math.max(iv.t0,iv.t1);
    const key=iv.pathId+'|'+iv.segmentIndex+'|'+(iv.pageId??'')+'|'+(iv.pageNumber??'');
    const list=byKey.get(key)??[];list.push({...iv,t0:lo,t1:hi});byKey.set(key,list);
  }
  const out:SourceInterval[]=[];
  for(const key of [...byKey.keys()].sort()){
    const sorted=byKey.get(key)!.sort((a,b)=>a.t0-b.t0||a.t1-b.t1);
    let cur=sorted[0];
    for(let i=1;i<sorted.length;i++){
      const next=sorted[i];
      if(next.t0<=cur.t1+eps)cur={...cur,t1:Math.max(cur.t1,next.t1)};
      else{out.push(cur);cur=next;}
    }
    out.push(cur);
  }
  return out;
}
export function sliceSourceIntervals(
  intervals:readonly SourceInterval[]|undefined,
  x:number,
  y:number,
):SourceInterval[]|undefined{
  if(!intervals?.length)return undefined;
  const loFrac=Math.max(0,Math.min(1,x)),hiFrac=Math.max(loFrac,Math.min(1,y));
  if(hiFrac-loFrac<=1e-9)return [];
  const total=intervals.reduce((sum,iv)=>sum+Math.max(1e-6,Math.abs(iv.t1-iv.t0)),0);
  if(total<=1e-9)return intervals.map(iv=>({...iv}));
  const targetLo=loFrac*total,targetHi=hiFrac*total,out:SourceInterval[]=[];
  let acc=0;
  for(const iv of intervals){
    const weight=Math.max(1e-6,Math.abs(iv.t1-iv.t0));
    const end=acc+weight;
    const oLo=Math.max(targetLo,acc),oHi=Math.min(targetHi,end);
    if(oHi-oLo>1e-9){
      const f0=(oLo-acc)/weight,f1=(oHi-acc)/weight;
      out.push({...iv,t0:iv.t0+(iv.t1-iv.t0)*f0,t1:iv.t0+(iv.t1-iv.t0)*f1});
    }
    acc=end;
  }
  return out;
}
export function intervalsOverlap(a:readonly SourceInterval[],b:readonly SourceInterval[],eps=1e-6):boolean{
  for(const x of a)for(const y of b){
    if(x.pathId!==y.pathId||x.segmentIndex!==y.segmentIndex)continue;
    if(x.pageId&&y.pageId&&x.pageId!==y.pageId)continue;
    if(x.pageNumber&&y.pageNumber&&x.pageNumber!==y.pageNumber)continue;
    if(Math.min(x.t1,y.t1)-Math.max(x.t0,y.t0)>eps)return true;
  }
  return false;
}
export function activeExclusionRects(profile:RegionProfile):Box[]{
  const rects=[...(profile.excludedRects??[])];
  for(const mask of profile.excludedMasks??[]){
    if(!mask.targets?.length||!profile.targets?.length||mask.targets.some(t=>profile.targets!.includes(t)))
      rects.push(mask.rect);
  }
  return rects;
}
/** A source clip is retained on the native path; do not derive untrimmed engineering lengths from it. */
function hasSourceClip(clips:readonly CadPathClip[]|undefined):boolean{return Boolean(clips?.length);}
export function extractPieces(scene:AcquiredRegion,profile:RegionProfile):CurvePiece[]{
  const result:CurvePiece[]=[];
  const exclusions=activeExclusionRects(profile);
  const pageId=scene.input.region.pageId,pageNumber=scene.input.region.pageNumber;
  for(const path of scene.paths){
    if(path.content||path.paintingOp==='clip-only'||profile.layers&&!profile.layers.includes(path.layerName??''))continue;
    const segments=pathSegments(path);
    segments.forEach((curve,i)=>{
      let pieces=splitCurveWithRanges(curve,scene.input.region.rect,true);
      for(const box of exclusions){
        pieces=pieces.flatMap(parent=>
          splitCurveWithRanges(parent.segment,box,false).map(child=>({
            segment:child.segment,
            t0:parent.t0+(parent.t1-parent.t0)*child.t0,
            t1:parent.t0+(parent.t1-parent.t0)*child.t1,
          })),
        );
        if(!pieces.length)break;
      }
      pieces.forEach((part,j)=>{
        if(part.segment.kind==='line'&&dist(part.segment.line.a,part.segment.line.b)<1e-8)return;
        const interval:SourceInterval={pathId:path.id,segmentIndex:i,t0:part.t0,t1:part.t1,
          ...(pageId?{pageId}:{}),...(pageNumber?{pageNumber}:{})};
        result.push({id:path.id+'/'+i+'/'+j,pathId:path.id,curve:part.segment,interval,layer:path.layerName,
          strokeWidth:path.strokeWidth,style:JSON.stringify([path.layerName,path.strokeColor,path.dashArray,path.strokeWidth]),
          paint:path.paintingOp,closed:path.subpaths.some(p=>p.isClosed),dashed:Boolean(path.dashArray?.some(n=>n>0)),clipped:hasSourceClip(path.clips)});
      });
    });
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
