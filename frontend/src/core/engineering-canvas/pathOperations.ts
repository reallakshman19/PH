import type { Point2D,AffineMatrix2D,CadPathSubpath } from '../cad-geometry/types';
import type { NativePathData } from './nativePaths';
import { lineSegmentHits,pathSegments } from './curveIntersections';
import { ellipseSubpath,parseAnalyticEllipse } from './analyticEllipse';

const lerp=(a:Point2D,b:Point2D,t:number):Point2D=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
function singleStroke(data:NativePathData):CadPathSubpath {
  if(data.content||data.paintingOp!=='stroke'||data.subpaths.length!==1||data.dashArray?.some(n=>n>0))
    throw Error('This operation requires a single solid-stroke path.');
  return data.subpaths[0];
}
function lineData(data:NativePathData,a:Point2D,b:Point2D):NativePathData {
  return {...data,subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}]};
}
function cubicData(data:NativePathData,a:Point2D,b:Point2D,c:Point2D,d:Point2D):NativePathData {
  return {...data,subpaths:[{points:[a,b,c,d],isClosed:false,operations:[{type:'move',point:a},{type:'curve',p1:b,p2:c,p3:d}]}]};
}
export function isSimpleLine(data:NativePathData):boolean {
  const sub=data.subpaths[0];
  return !data.content&&!data.analytic&&data.paintingOp==='stroke'&&!data.dashArray?.some(n=>n>0)&&
    data.subpaths.length===1&&!sub.isClosed&&sub.operations.length===2&&sub.operations[0].type==='move'&&sub.operations[1].type==='line';
}
export function canSplitPath(data:NativePathData):boolean {
  if(data.paintingOp!=='stroke'||data.dashArray?.some(n=>n>0)||data.subpaths.length!==1)return false;
  if(data.analytic)return true;
  const sub=data.subpaths[0];
  return !sub.isClosed&&sub.operations.length===2&&sub.operations[0].type==='move'&&
    (sub.operations[1].type==='line'||sub.operations[1].type==='curve');
}
/** Positive distance extends, negative trims. Distances are local CAD units. */
export function resizeLineEnd(data:NativePathData,end:'start'|'end',distance:number):NativePathData {
  if(!isSimpleLine(data)||!Number.isFinite(distance))throw Error('Select a single solid straight line and enter a finite distance.');
  const ops=singleStroke(data).operations;
  const a=ops[0],b=ops[1];
  if(a.type!=='move'||b.type!=='line')throw Error('Not a straight line.');
  const length=Math.hypot(b.point.x-a.point.x,b.point.y-a.point.y);
  if(!(length>0&&length+distance>0))throw Error('Trim would remove or reverse the entire line.');
  return end==='start'?lineData(data,lerp(a.point,b.point,-distance/length),b.point):
    lineData(data,a.point,lerp(a.point,b.point,1+distance/length));
}
/** Exact parametric split; De Casteljau preserves the cubic without sampling. */
export function splitNativePath(data:NativePathData,t:number):[NativePathData,NativePathData] {
  if(!canSplitPath(data)||!(t>0&&t<1&&Number.isFinite(t)))throw Error('Split requires a single line, cubic or analytic curve and a fraction strictly between 0 and 1.');
  if(data.analytic){
    const e=data.analytic,first=parseAnalyticEllipse({...e,sweep:e.sweep*t});
    const second=parseAnalyticEllipse({...e,start:e.start+e.sweep*t,sweep:e.sweep*(1-t)});
    return [{...data,analytic:first,subpaths:[ellipseSubpath(first)]},{...data,analytic:second,subpaths:[ellipseSubpath(second)]}];
  }
  const [a,b]=singleStroke(data).operations;
  if(a.type!=='move')throw Error('Invalid path start.');
  if(b.type==='line'){
    const p=lerp(a.point,b.point,t);
    return [lineData(data,a.point,p),lineData(data,p,b.point)];
  }
  if(b.type!=='curve')throw Error('Invalid split path.');
  const q0=lerp(a.point,b.p1,t),q1=lerp(b.p1,b.p2,t),q2=lerp(b.p2,b.p3,t);
  const r0=lerp(q0,q1,t),r1=lerp(q1,q2,t),p=lerp(r0,r1,t);
  return [cubicData(data,a.point,q0,r0,p),cubicData(data,p,r1,q2,b.p3)];
}
/** Inverse similarity transform after removing the separate page translation. */
export function worldToPathPoint(p:Point2D,dx:number,dy:number,m?:AffineMatrix2D):Point2D {
  const x=p.x-dx,y=p.y-dy;
  if(!m)return {x,y};
  const [a,b,c,d,e,f]=m,scale=Math.hypot(a,b);
  if(!(scale>0&&Number.isFinite(scale)))throw Error('Invalid path transformation.');
  return {x:((a/scale)*(x-e)+(b/scale)*(y-f))/scale,
    y:((c/scale)*(x-e)+(d/scale)*(y-f))/scale};
}

/** Select the nearest actual boundary crossing to the chosen target endpoint.
 * The boundary is finite; only the target's selected end may be extended.
 * No boundary geometry is changed, and overlapping/coincident paths have no isolated cut.
 */
export function resizeLineToBoundary(
  target:NativePathData,boundary:NativePathData,end:'start'|'end',mode:'trim'|'extend',
):NativePathData{
  if(!isSimpleLine(target))throw Error('Select a solid straight native line as the target.');
  const [segment]=pathSegments(target);
  if(segment.kind!=='line')throw Error('Invalid target line.');
  const line=segment.line,length=Math.hypot(line.b.x-line.a.x,line.b.y-line.a.y);
  if(!(length>0&&Number.isFinite(length)))throw Error('Degenerate target line.');
  const epsilon=1e-9;
  const candidates=pathSegments(boundary).flatMap(s=>lineSegmentHits(line,s,mode==='trim'));
  const accepted=candidates.filter(h=>{
    if(mode==='trim')return h.t>epsilon&&h.t<1-epsilon;
    return end==='start'?h.t< -epsilon:h.t>1+epsilon;
  }).sort((a,b)=>end==='start'
    ? Math.abs(a.t)-Math.abs(b.t)
    : Math.abs(a.t-1)-Math.abs(b.t-1));
  const hit=accepted[0];
  if(!hit)throw Error(mode==='trim'?'No interior boundary intersection.':'No boundary intersection beyond the selected endpoint.');
  return lineData(target,end==='start'?hit.point:line.a,end==='end'?hit.point:line.b);
}
