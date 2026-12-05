import {selectMatching} from './matching';
import {consolidateBoundaries} from './boundaryChains';
import {proposeStraightCenterline} from '../scaled-plan/straightCenterline';
import {segmentEnvelope,type PathSegment} from '../engineering-canvas/curveIntersections';
import {boxesOverlap,dist,dot,sub,lerp,pointAt,reverse,curveLength,mergeIntervals,sliceSourceIntervals,expandBox,SpatialEnvelopeGrid} from './geometry';
import type {CurvePiece,RegionProfile,Route,Box,RasterTrace,SourceInterval} from './contracts';
type Pair={a:CurvePiece;b:CurvePiece;curve:PathSegment;width:number;score:number;endWidths?:readonly [number,number]};
const finite=(n:number)=>Number.isFinite(n)&&n>0;
const pieceIntervals=(p:CurvePiece):readonly SourceInterval[]=>p.memberIntervals??(p.interval?[p.interval]:[]);
const route=(kind:Route['kind'],curve:PathSegment,ids:readonly string[],width?:number,layer?:string,sourceIntervals?:readonly SourceInterval[]):Route=>({
  id:JSON.stringify([kind,...[...ids].sort()]),kind,curve,sourceIds:ids,...(sourceIntervals?.length?{sourceIntervals}:{}),graphicalWidthPt:width,layer});
const stroked=(p:CurvePiece)=>p.paint.includes('stroke');
const filled=(p:CurvePiece)=>p.paint.includes('fill');
function widthAllowed(n:number,p:RegionProfile){return finite(n)&&n>=p.minPairWidthPt&&n<=p.maxPairWidthPt;}
function linePair(a:CurvePiece,b:CurvePiece,p:RegionProfile,box:Box):Pair|undefined{
  if(a.curve.kind!=='line'||b.curve.kind!=='line')return;
  const A=a.curve.line,B=b.curve.line,u0=sub(A.b,A.a),v=sub(B.b,B.a),la=dist(A.a,A.b),lb=dist(B.a,B.b);
  if(!la||!lb||Math.abs(dot(u0,v)/(la*lb))<Math.cos(25*Math.PI/180))return;
  const u={x:u0.x/la,y:u0.y/la},n={x:-u.y,y:u.x};
  const aa=[dot(A.a,u),dot(A.b,u)].sort((x,y)=>x-y),bb=[dot(B.a,u),dot(B.b,u)].sort((x,y)=>x-y);
  const lo=Math.max(aa[0],bb[0]),hi=Math.min(aa[1],bb[1]),overlap=hi-lo;
  if(overlap<=p.tolerancePt)return;
  const at=(s:typeof A,t:number)=>lerp(s.a,s.b,(t-dot(s.a,u))/dot(sub(s.b,s.a),u));
  const a0=at(A,lo),a1=at(A,hi),b0=at(B,lo),b1=at(B,hi);
  const w0=dot(sub(b0,a0),n),w1=dot(sub(b1,a1),n),width=(Math.abs(w0)+Math.abs(w1))/2;
  if(w0*w1<=0||!widthAllowed(Math.abs(w0),p)||!widthAllowed(Math.abs(w1),p)||overlap<Math.max(width*1.5,p.tolerancePt))return;
  const taper=Math.abs(w0-w1)>Math.max(p.tolerancePt,width*.05);
  if(!taper&&Math.abs(dot(u0,v)/(la*lb))<Math.cos(2*Math.PI/180))return;
  if(taper&&overlap/Math.max(la,lb)<.8)return;
  let curve:PathSegment={kind:'line',line:{a:lerp(a0,b0,.5),b:lerp(a1,b1,.5)}};
  // Reuse the existing straight-outline calculation whenever its interactive thresholds admit the pair.
  try{
    if(taper)return {a,b,curve,width,score:overlap/Math.max(la,lb)+overlap/(overlap+width)-.35,endWidths:[Math.abs(w0),Math.abs(w1)]};
    const s=proposeStraightCenterline({span:[A.a,A.b],pieceIds:[a.id],bandCount:1,layer:a.layer},
      {span:[B.a,B.b],pieceIds:[b.id],bandCount:1,layer:b.layer},box);
    curve={kind:'line',line:{a:s.span[0],b:s.span[1]}};
  }catch{/* Short or narrow valid pairs use the same midpoint calculation above. */}
  return {a,b,curve,width,score:overlap/Math.max(la,lb)+overlap/(overlap+width)};
}
function cubicPair(a:CurvePiece,b:CurvePiece,p:RegionProfile):Pair|undefined{
  if(a.curve.kind!=='cubic'||b.curve.kind!=='cubic')return;
  const A=a.curve;
  const B=dist(pointAt(A,0),pointAt(b.curve,0))+dist(pointAt(A,1),pointAt(b.curve,1))<=
    dist(pointAt(A,0),pointAt(b.curve,1))+dist(pointAt(A,1),pointAt(b.curve,0))?b.curve:reverse(b.curve);
  if(B.kind!=='cubic')return;
  const widths:number[]=[];
  for(let i=0;i<=8;i++)widths.push(dist(pointAt(A,i/8),pointAt(B,i/8)));
  const width=widths.reduce((s,n)=>s+n,0)/widths.length;
  if(!widthAllowed(width,p)||Math.max(...widths)-Math.min(...widths)>Math.max(p.tolerancePt,width*.12))return;
  const mid=(k:keyof typeof A.cubic)=>lerp(A.cubic[k],B.cubic[k],.5);
  const curve:PathSegment={kind:'cubic',cubic:{p0:mid('p0'),p1:mid('p1'),p2:mid('p2'),p3:mid('p3')}};
  if(curveLength(curve)<width)return;
  return {a,b,curve,width,score:1.5};
}
/** Pair corresponding concentric circular/elliptical arcs, preserving analytic geometry.
 * Match direction and parametric endpoints rather than sampled straight segments. */
function ellipsePair(a:CurvePiece,b:CurvePiece,p:RegionProfile):Pair|undefined{
  if(a.curve.kind!=='ellipse'||b.curve.kind!=='ellipse')return;
  const A=a.curve,e=A.ellipse;
  const B0=b.curve;
  const B=dist(pointAt(A,0),pointAt(B0,0))+dist(pointAt(A,1),pointAt(B0,1))<=dist(pointAt(A,0),pointAt(B0,1))+dist(pointAt(A,1),pointAt(B0,0))?B0:reverse(B0);
  if(B.kind!=='ellipse')return;
  const f=B.ellipse,angleDiff=(x:number,y:number)=>Math.abs(Math.atan2(Math.sin(x-y),Math.cos(x-y)));
  if(dist(e.center,f.center)>p.tolerancePt||Math.abs(e.sweep-f.sweep)>.04||angleDiff(e.rotation,f.rotation)>.04||angleDiff(e.start,f.start)>.04)return;
  const dx=f.rx-e.rx,dy=f.ry-e.ry;
  if(dx*dy<=0||!widthAllowed(Math.abs(dx),p)||!widthAllowed(Math.abs(dy),p))return;
  const width=(Math.abs(dx)+Math.abs(dy))/2;
  const curve:PathSegment={kind:'ellipse',ellipse:{...e,center:lerp(e.center,f.center,.5),rx:(e.rx+f.rx)/2,ry:(e.ry+f.ry)/2}};
  if(curveLength(curve)<width*1.5)return;
  return {a,b,curve,width,score:1.8};
}
/** Sweep local envelopes, then deterministic best-first pairing. Competing sources remain in the scene. */
export function pairBoundaries(pieces:readonly CurvePiece[],p:RegionProfile,box:Box,fillOnly=false):Route[]{
  const eligible=pieces.filter(x=>!x.clipped&&!x.dashed&&(fillOnly?filled(x):stroked(x)));
  const ordered=(fillOnly?eligible:consolidateBoundaries(eligible,p.tolerancePt))
    .map(x=>({x,b:segmentEnvelope(x.curve)})).sort((a,b)=>a.b.x-b.b.x||a.x.id.localeCompare(b.x.id));
  const pairs:Pair[]=[];
  for(let i=0;i<ordered.length;i++){
    const a=ordered[i];
    for(let j=i+1;j<ordered.length;j++){
      const b=ordered[j],gap=p.maxPairWidthPt;
      if(b.b.x>a.b.x+a.b.width+gap)break;
      if(b.b.y>a.b.y+a.b.height+gap||a.b.y>b.b.y+b.b.height+gap||a.x.layer!==b.x.layer)continue;
      if(fillOnly&&a.x.pathId!==b.x.pathId)continue;
      if(a.x.curve.kind!==b.x.curve.kind)continue;
      const hit=linePair(a.x,b.x,p,box)??cubicPair(a.x,b.x,p)??ellipsePair(a.x,b.x,p);
      if(hit)pairs.push(hit);
    }
  }
  pairs.sort((a,b)=>b.score-a.score||a.width-b.width||a.a.id.localeCompare(b.a.id)||a.b.id.localeCompare(b.b.id));
  return selectMatching(pairs.map(q=>({...q,left:q.a.id,right:q.b.id,weight:q.score}))).map(q=>({
    ...route(fillOnly?'filled-outline':'paired-boundary',q.curve,[...(q.a.memberIds??[q.a.id]),...(q.b.memberIds??[q.b.id])],q.width,q.a.layer,mergeIntervals([...pieceIntervals(q.a),...pieceIntervals(q.b)])),
    ...(q.endWidths?{graphicalEndWidthsPt:q.endWidths,componentHint:'reducer' as const}:{})
  }));
}
export function centerlines(pieces:readonly CurvePiece[],p:RegionProfile,thick=false):Route[]{
  return pieces.filter(x=>stroked(x)&&!x.clipped&&!x.closed&&(!thick||x.strokeWidth>=p.thickStrokePt))
    .map(x=>route(thick?'thick-stroke':'centerline',x.curve,x.memberIds??[x.id],thick?x.strokeWidth:undefined,x.layer,pieceIntervals(x)));
}
export function rasterRoutes(traces:readonly RasterTrace[]):Route[]{
  return traces.flatMap(t=>t.points.slice(1).flatMap((b,i)=>{
    const a=t.points[i];
    return dist(a,b)>1e-8?[route('raster-stroke',{kind:'line',line:{a,b}},[t.id+'/'+i],t.graphicalWidthPt,undefined,[{pathId:t.id,segmentIndex:i,t0:0,t1:1}])]:[];
  }));
}
/** Only full-shape geometric overlap suppresses a secondary route; retain partial overlaps for editing. */
export function sameRoute(a:Route,b:Route,tol:number):boolean{
  if(a.layer!==undefined&&b.layer!==undefined&&a.layer!==b.layer)return false;
  const direct=dist(pointAt(a.curve,0),pointAt(b.curve,0))+dist(pointAt(a.curve,1),pointAt(b.curve,1))<=
    dist(pointAt(a.curve,0),pointAt(b.curve,1))+dist(pointAt(a.curve,1),pointAt(b.curve,0));
  return [0,.25,.5,.75,1].every(t=>dist(pointAt(a.curve,t),pointAt(b.curve,direct?t:1-t))<=tol);
}
/** Remove only collinear covered intervals of secondary linework; retain uncovered tails. */
function subtractLine(r:Route,a:Route,tol:number):Route[]{
  if(r.curve.kind!=='line'||a.curve.kind!=='line'||r.layer!==undefined&&a.layer!==undefined&&r.layer!==a.layer)return [r];
  const s=r.curve.line,q=a.curve.line,v=sub(s.b,s.a),length=dist(s.a,s.b);
  if(length<1e-8)return [r];
  const u={x:v.x/length,y:v.y/length},n={x:-u.y,y:u.x};
  if([q.a,q.b].some(p=>Math.abs(dot(sub(p,s.a),n))>tol))return [r];
  const t=[dot(sub(q.a,s.a),u)/length,dot(sub(q.b,s.a),u)/length].sort((x,y)=>x-y);
  const lo=Math.max(0,t[0]),hi=Math.min(1,t[1]);
  if((hi-lo)*length<=tol)return [r];
  return [[0,lo],[hi,1]].filter(([x,y])=>(y-x)*length>tol).map(([x,y])=>{
    const sliced=sliceSourceIntervals(r.sourceIntervals,x,y);
    return {
      ...r,
      ...(sliced?.length?{sourceIntervals:sliced}:{}),
      id:JSON.stringify([r.id,x,y]),
      curve:{kind:'line',line:{a:lerp(s.a,s.b,x),b:lerp(s.a,s.b,y)}},
    };
  });
}
function corridorMatches(primary:Route,raster:Route,tol:number):boolean{
  if(primary.layer!==undefined&&raster.layer!==undefined&&primary.layer!==raster.layer)return false;
  if(sameRoute(primary,raster,tol))return true;
  if(raster.kind!=='raster-stroke'||primary.curve.kind==='line')return false;
  // Compare traced raster polyline segment against a curved pipe corridor (ellipse / cubic).
  const curveSamples=Array.from({length:17},(_,i)=>pointAt(primary.curve,i/16));
  return [0,.25,.5,.75,1].every(t=>{
    const p=pointAt(raster.curve,t);
    return curveSamples.some(q=>dist(p,q)<=tol);
  });
}
export function reconcile(primary:readonly Route[],secondary:readonly Route[],tol:number):Route[]{
  const result=[...primary];
  const grid=new SpatialEnvelopeGrid<number>(Math.max(16,tol*16));
  const boxes=result.map((r,idx)=>{
    const box=expandBox(segmentEnvelope(r.curve),Math.max(tol,(r.graphicalWidthPt??0)*.6+4));
    grid.insert(idx,box);
    return box;
  });
  for(const r of secondary){
    const isRaster=r.kind==='raster-stroke';
    const fragments=[r];
    for(let fIdx=0;fIdx<fragments.length;fIdx++){
      const f=fragments[fIdx];
      const fPad=isRaster?Math.max(tol,8+(f.graphicalWidthPt??0)*.25):tol;
      const fBox=expandBox(segmentEnvelope(f.curve),fPad);
      const candidates=grid.query(fBox).sort((a,b)=>a-b);
      let replaced=false;
      for(const i of candidates){
        if(!boxesOverlap(fBox,boxes[i]))continue;
        const a=result[i];
        const effTol=isRaster?Math.max(tol,Math.min(8,(a.graphicalWidthPt??0)*.55+(f.graphicalWidthPt??0)*.25)):tol;
        const tails=corridorMatches(a,f,effTol)?[]:subtractLine(f,a,effTol);
        if(tails.length!==1||tails[0]!==f){
          const intervals=mergeIntervals([...(result[i].sourceIntervals??[]),...(f.sourceIntervals??[])]);
          result[i]={...result[i],sourceIds:[...new Set([...result[i].sourceIds,...f.sourceIds])].sort(),...(intervals.length?{sourceIntervals:intervals}:{})};
          fragments.splice(fIdx,1,...tails);
          replaced=true;
          break;
        }
      }
      if(replaced)fIdx--;
    }
    for(const frag of fragments){
      const nextIdx=result.length;
      const box=expandBox(segmentEnvelope(frag.curve),Math.max(tol,(frag.graphicalWidthPt??0)*.6+4));
      result.push(frag);
      boxes.push(box);
      grid.insert(nextIdx,box);
    }
  }
  return result;
}
