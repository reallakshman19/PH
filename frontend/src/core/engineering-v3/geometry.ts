import type {Point2D,CadHarvestedPath,CadPathClip} from '../cad-geometry/types';
import {evaluateCubicBezier,splitCubicBezier} from '../cad-geometry/arcFitting';
import {clipOutline} from '../scaled-plan/straightCenterline';
import {pathSegments,segmentEnvelope,unitPolynomialRoots,lineEllipseHits,type PathSegment,type Cubic} from '../engineering-canvas/curveIntersections';
import {ellipsePoint} from '../engineering-canvas/analyticEllipse';
import {pathPaintBounds} from '../engineering-canvas/pathBounds';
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
function slice(c:Cubic,lo:number,hi:number):Cubic{
  const left=splitCubicBezier(c,hi)[0];return lo===0?left:splitCubicBezier(left,lo/hi)[1];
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
export interface SurvivingIntervalSlice{f0:number;f1:number;intervals:SourceInterval[]}
const sameIntervalSource=(a:SourceInterval,b:SourceInterval)=>
  a.pathId===b.pathId&&a.segmentIndex===b.segmentIndex
  &&(!a.pageId||!b.pageId||a.pageId===b.pageId)
  &&(!a.pageNumber||!b.pageNumber||a.pageNumber===b.pageNumber);
/** Subtract owned intervals from candidate route intervals, preserving surviving normalized curve slices. */
export function survivingCurveSlices(
  candIntervals:readonly SourceInterval[],
  ownedIntervals:readonly SourceInterval[],
  eps=1e-6,
):SurvivingIntervalSlice[]{
  if(!candIntervals.length)return [];
  const total=candIntervals.reduce((sum,iv)=>sum+Math.max(1e-6,Math.abs(iv.t1-iv.t0)),0);
  if(total<=1e-9)return [];
  const pieces:SurvivingIntervalSlice[]=[];
  let acc=0;
  for(const iv of candIntervals){
    const lo=Math.min(iv.t0,iv.t1),hi=Math.max(iv.t0,iv.t1),weight=Math.max(1e-6,hi-lo);
    let ranges:Array<readonly [number,number]>=[[lo,hi]];
    for(const own of ownedIntervals){
      if(!sameIntervalSource(iv,own))continue;
      const o0=Math.min(own.t0,own.t1),o1=Math.max(own.t0,own.t1);
      ranges=ranges.flatMap(([r0,r1])=>{
        if(o1<=r0+eps||o0>=r1-eps)return [[r0,r1] as const];
        const kept:Array<readonly [number,number]>=[];
        if(o0-r0>eps)kept.push([r0,o0] as const);
        if(r1-o1>eps)kept.push([o1,r1] as const);
        return kept;
      });
      if(!ranges.length)break;
    }
    for(const [s0,s1] of ranges){
      const frac0=(acc+(iv.t1>=iv.t0?s0-lo:hi-s1))/total;
      const frac1=(acc+(iv.t1>=iv.t0?s1-lo:hi-s0))/total;
      pieces.push({f0:Math.min(frac0,frac1),f1:Math.max(frac0,frac1),intervals:[{...iv,t0:s0,t1:s1}]});
    }
    acc+=weight;
  }
  pieces.sort((a,b)=>a.f0-b.f0||a.f1-b.f1);
  const merged:SurvivingIntervalSlice[]=[];
  for(const p of pieces){
    const prev=merged[merged.length-1];
    if(prev&&p.f0<=prev.f1+1e-6){
      merged[merged.length-1]={f0:prev.f0,f1:Math.max(prev.f1,p.f1),intervals:mergeIntervals([...prev.intervals,...p.intervals],eps)};
    }else merged.push(p);
  }
  return merged;
}
/** Extract sub-curve over normalized parameter interval [t0, t1]. */
export function sliceCurveFraction(s:PathSegment,t0:number,t1:number):PathSegment{
  const lo=Math.max(0,Math.min(1,t0)),hi=Math.max(lo,Math.min(1,t1));
  if(s.kind==='line')return {kind:'line',line:{a:pointAt(s,lo),b:pointAt(s,hi)}};
  if(s.kind==='ellipse')return {kind:'ellipse',ellipse:{...s.ellipse,start:s.ellipse.start+s.ellipse.sweep*lo,sweep:s.ellipse.sweep*(hi-lo)}};
  return {kind:'cubic',cubic:slice(s.cubic,lo,hi)};
}
function projectPointOnSegment(s:PathSegment,p:Point2D,tol:number):number|undefined{
  if(s.kind==='line'){
    const {a,b}=s.line,dx=b.x-a.x,dy=b.y-a.y,lenSq=dx*dx+dy*dy;
    if(lenSq<=1e-12)return dist(a,p)<=tol?0:undefined;
    const t=((p.x-a.x)*dx+(p.y-a.y)*dy)/lenSq;
    const clamped=Math.max(0,Math.min(1,t));
    return dist(lerp(a,b,clamped),p)<=Math.max(tol,1e-3)?clamped:undefined;
  }
  let bestT=0,bestD=Infinity;
  const steps=s.kind==='ellipse'?64:48;
  for(let i=0;i<=steps;i++){const t=i/steps,d=dist(pointAt(s,t),p);if(d<bestD){bestD=d;bestT=t;}}
  let lo=Math.max(0,bestT-1/steps),hi=Math.min(1,bestT+1/steps);
  for(let iter=0;iter<16;iter++){
    const m1=lo+(hi-lo)/3,m2=hi-(hi-lo)/3;
    if(dist(pointAt(s,m1),p)<=dist(pointAt(s,m2),p))hi=m2;else lo=m1;
  }
  const t=(lo+hi)/2;
  return dist(pointAt(s,t),p)<=Math.max(tol,1e-2)?t:undefined;
}
/** Map a trimmed sub-curve back onto its parent curve parameter range [t0, t1]. */
export function projectCurveSubInterval(parent:PathSegment,child:PathSegment,tol=1e-2):readonly [number,number]|undefined{
  if(parent.kind!==child.kind)return undefined;
  const tA=projectPointOnSegment(parent,pointAt(child,0),tol);
  const tB=projectPointOnSegment(parent,pointAt(child,1),tol);
  if(tA===undefined||tB===undefined)return undefined;
  const lo=Math.min(tA,tB),hi=Math.max(tA,tB);
  return hi-lo>1e-6?[lo,hi] as const:undefined;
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
/** A single nonzero rectangle must be proved from its operations, not a corner bbox.
 * Corner order matters: a bowtie or part-rectangle can have identical extrema. */
function sourceClipRect(clip:CadPathClip):Box|undefined{
  if(clip.rule!=='nonzero'||clip.subpaths.length!==1)return;
  const subpath=clip.subpaths[0],ops=subpath.operations,first=ops[0];
  if(first?.type!=='move')return;
  const closes=ops.at(-1)?.type==='close',body=ops.slice(1,closes?-1:undefined);
  if(body.length!==3&&body.length!==4)return;
  const corners:Point2D[]=[first.point];
  for(const op of body){
    if(op.type!=='line')return;
    corners.push(op.point);
  }
  const same=(a:Point2D,b:Point2D)=>a.x===b.x&&a.y===b.y;
  if(corners.length===5&&!same(corners.pop()!,corners[0]))return;
  // PDF clipping uses the filled path: a final straight closure may be implicit.
  if(corners.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))return;
  const axes=corners.map((a,i)=>{
    const b=corners[(i+1)%corners.length];
    return a.x===b.x&&a.y!==b.y?'y':a.y===b.y&&a.x!==b.x?'x':undefined;
  });
  if(axes.some((axis,i)=>!axis||axis===axes[(i+1)%axes.length]))return;
  const x=Math.min(...corners.map(p=>p.x)),y=Math.min(...corners.map(p=>p.y));
  return {x,y,width:Math.max(...corners.map(p=>p.x))-x,height:Math.max(...corners.map(p=>p.y))-y};
}

/** A source clip is retained unchanged. Engineering may use the untrimmed shape
 * only if each clip provably contains the full centerline/fill and stroke. */
export function sourceClipMayAffectPath(path:CadHarvestedPath,segments=pathSegments(path)):boolean{
  if(!path.clips?.length)return false;
  if(!segments.length)return true;
  let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
  // Cubic control hull and the whole analytic ellipse are conservative even for cropped pieces.
  for(const segment of segments){
    const b=segmentEnvelope(segment);
    x=Math.min(x,b.x);y=Math.min(y,b.y);right=Math.max(right,b.x+b.width);bottom=Math.max(bottom,b.y+b.height);
  }
  if(![x,y,right,bottom].every(Number.isFinite))return true;
  if(path.paintingOp.includes('stroke')&&(!Number.isFinite(path.strokeWidth)||path.strokeWidth<=0))return true;
  // The extractor records the average of both CTM column norms, rounded to
  // 0.001 pt. Twice that average bounds the largest transformed stroke radius.
  const paint=pathPaintBounds({...path,strokeWidth:(path.strokeWidth+.0005)*2},{x,y,width:right-x,height:bottom-y});
  return !paint||!path.clips.every(clip=>{
    const rect=sourceClipRect(clip);
    return rect&&paint.x>rect.x&&paint.y>rect.y&&paint.x+paint.width<rect.x+rect.width&&paint.y+paint.height<rect.y+rect.height;
  });
}

/** A solid stroke of A -> B -> close retraces identical geometry. Admit only
 * its forward interval as a centerline; never reopen a genuine closed polyline. */
function redundantStrokeClosure(path:CadHarvestedPath):boolean{
  if(path.analytic||path.paintingOp!=='stroke'||path.subpaths.length!==1||path.dashArray?.some(n=>n>0))return false;
  const {isClosed,operations:ops}=path.subpaths[0];
  return ops[0]?.type==='move'&&ops[1]?.type==='line'&&
    ((isClosed&&ops.length===2)||(ops.length===3&&ops[2].type==='close'));
}

export function extractPieces(scene:AcquiredRegion,profile:RegionProfile):CurvePiece[]{
  const result:CurvePiece[]=[];
  const exclusions=activeExclusionRects(profile);
  const pageId=scene.input.region.pageId,pageNumber=scene.input.region.pageNumber;
  for(const path of scene.paths){
    if(path.content||path.paintingOp==='clip-only'||profile.layers&&!profile.layers.includes(path.layerName??''))continue;
    const original=pathSegments(path),clipped=sourceClipMayAffectPath(path,original);
    const redundantClose=redundantStrokeClosure(path);
    const closed=!redundantClose&&path.subpaths.some(s=>s.isClosed||s.operations.some(op=>op.type==='close'));
    const segments=redundantClose?original.slice(0,1):original;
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
          paint:path.paintingOp,closed,dashed:Boolean(path.dashArray?.some(n=>n>0)),clipped});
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
export function expandBox(b:Box,pad:number):Box{
  return {x:b.x-pad,y:b.y-pad,width:b.width+2*pad,height:b.height+2*pad};
}
export function boxesOverlap(a:Box,b:Box):boolean{
  return a.x<=b.x+b.width&&a.x+a.width>=b.x&&a.y<=b.y+b.height&&a.y+a.height>=b.y;
}
/** Lightweight deterministic 2D AABB spatial hash grid replacing O(N^2) region sweeps. */
export class SpatialEnvelopeGrid<T>{
  private readonly cells=new Map<string,T[]>();
  private readonly entries:{item:T;box:Box}[]=[];
  private readonly overflow:{item:T;box:Box}[]=[];
  private readonly cellSize:number;
  constructor(cellSize=24){this.cellSize=Number.isFinite(cellSize)?Math.max(1,cellSize):24;}
  private range(box:Box){
    const s=this.cellSize,r=[Math.floor(box.x/s),Math.floor((box.x+box.width)/s),Math.floor(box.y/s),Math.floor((box.y+box.height)/s)] as const;
    return r.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<Number.MAX_SAFE_INTEGER-2)&&
      r[1]>=r[0]&&r[3]>=r[2]&&(r[1]-r[0]+1)*(r[3]-r[2]+1)<=4096?r:undefined;
  }
  insert(item:T,box:Box):void{
    const entry={item,box};this.entries.push(entry);
    const r=this.range(box);if(!r){this.overflow.push(entry);return;}
    const [x0,x1,y0,y1]=r;
    for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){
      const k=x+','+y,bucket=this.cells.get(k);
      if(bucket)bucket.push(item);else this.cells.set(k,[item]);
    }
  }
  query(box:Box):T[]{
    const r=this.range(box),seen=new Set<T>();
    if(!r)return [...new Set(this.entries.filter(e=>boxesOverlap(e.box,box)).map(e=>e.item))];
    const [x0,x1,y0,y1]=r;
    for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(const item of this.cells.get(x+','+y)??[])seen.add(item);
    for(const e of this.overflow)if(boxesOverlap(e.box,box))seen.add(e.item);
    return [...seen];
  }
}
function sameCurveWithinTol(a:PathSegment,b:PathSegment,tol:number):boolean{
  if(a.kind!==b.kind)return false;
  const direct=dist(pointAt(a,0),pointAt(b,0))+dist(pointAt(a,1),pointAt(b,1))<=
    dist(pointAt(a,0),pointAt(b,1))+dist(pointAt(a,1),pointAt(b,0));
  return [0,.25,.5,.75,1].every(t=>dist(pointAt(a,t),pointAt(b,direct?t:1-t))<=tol);
}
function subsumedLine(longer:PathSegment,shorter:PathSegment,tol:number):boolean{
  if(longer.kind!=='line'||shorter.kind!=='line')return false;
  const A=longer.line,B=shorter.line,lenA=dist(A.a,A.b),lenB=dist(B.a,B.b);
  if(lenA<1e-8||lenB>lenA+tol)return false;
  const u={x:(A.b.x-A.a.x)/lenA,y:(A.b.y-A.a.y)/lenA},n={x:-u.y,y:u.x};
  if(Math.abs(dot(sub(B.a,A.a),n))>tol||Math.abs(dot(sub(B.b,A.a),n))>tol)return false;
  const ta=dot(sub(B.a,A.a),u),tb=dot(sub(B.b,A.a),u);
  return Math.min(ta,tb)>=-tol&&Math.max(ta,tb)<=lenA+tol;
}
const intervalsOfPiece=(p:CurvePiece):readonly SourceInterval[]=>p.memberIntervals??(p.interval?[p.interval]:[]);
/** Deduplicates overlaid exact and near-duplicate plotter primitives, retaining all source intervals. */
export function reconcileDuplicatePieces(pieces:readonly CurvePiece[],tol:number):CurvePiece[]{
  if(pieces.length<2)return [...pieces];
  const cellSize=Math.max(12,tol*12),grid=new SpatialEnvelopeGrid<number>(cellSize);
  // Process longest segments first so any subsumed overlapping duplicate merges cleanly into the longer span.
  const ordered=pieces.map((p,idx)=>({p,idx,len:curveLength(p.curve),box:segmentEnvelope(p.curve)}))
    .sort((a,b)=>b.len-a.len||a.idx-b.idx);
  const kept:CurvePiece[]=[];
  const keptBoxes:Box[]=[];
  const keptOrigIdx:number[]=[];
  for(const item of ordered){
    const p=item.p,queryBox=expandBox(item.box,tol);
    let matched=-1;
    for(const kIdx of grid.query(queryBox)){
      const existing=kept[kIdx];
      if(!boxesOverlap(queryBox,keptBoxes[kIdx]))continue;
      if(existing.paint!==p.paint||existing.closed!==p.closed||existing.clipped!==p.clipped||existing.dashed!==p.dashed||existing.layer!==p.layer)continue;
      if(Math.abs(existing.strokeWidth-p.strokeWidth)>Math.max(.15,.15*Math.max(existing.strokeWidth,p.strokeWidth)))continue;
      if(sameCurveWithinTol(existing.curve,p.curve,tol)||subsumedLine(existing.curve,p.curve,tol)){
        matched=kIdx;break;
      }
    }
    if(matched>=0){
      const existing=kept[matched];
      const memberIds=[...new Set([...(existing.memberIds??[existing.id]),...(p.memberIds??[p.id])])].sort();
      const memberIntervals=mergeIntervals([...intervalsOfPiece(existing),...intervalsOfPiece(p)]);
      kept[matched]={
        ...existing,
        memberIds,
        ...(memberIntervals.length?{memberIntervals}:{}),
      };
    }else{
      const nextIdx=kept.length;
      kept.push(p);
      keptBoxes.push(item.box);
      keptOrigIdx.push(item.idx);
      grid.insert(nextIdx,item.box);
    }
  }
  // Restore original harvest order deterministically.
  return kept.map((piece,i)=>({piece,order:keptOrigIdx[i]})).sort((a,b)=>a.order-b.order).map(x=>x.piece);
}
