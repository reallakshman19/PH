import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { insidePlan, type PlanSpan } from './planCalibration';

export type SelectedOutline = { span:PlanSpan; pieceIds:readonly string[]; bandCount:number; layer?:string };
export type StraightCenterline = { span:PlanSpan; lengthPt:number; displayedGapPt:number; outlines:readonly [PlanSpan,PlanSpan] };
type Piece = { id:string; span:PlanSpan; layer?:string; distance:number };

const delta=(a:Point2D,b:Point2D)=>({x:b.x-a.x,y:b.y-a.y});
const distance=(a:Point2D,b:Point2D)=>Math.hypot(b.x-a.x,b.y-a.y);
const lerp=(a:Point2D,b:Point2D,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
const dot=(a:Point2D,b:Point2D)=>a.x*b.x+a.y*b.y;

function pointSegmentDistance(p:Point2D, [a,b]:PlanSpan) {
  const v=delta(a,b);
  return distance(p,lerp(a,b,Math.max(0,Math.min(1,dot(delta(a,p),v)/dot(v,v)))));
}

/** Restrict all source pieces to the same confirmed plan area. */
export function clipOutline([a,b]:PlanSpan, box:SceneRect):PlanSpan|null{
  if(![a.x,a.y,b.x,b.y].every(Number.isFinite))return null;
  const v=delta(a,b);let low=0,high=1;
  for (const [p,q] of [[-v.x,a.x-box.x],[v.x,box.x+box.width-a.x],[-v.y,a.y-box.y],[v.y,box.y+box.height-a.y]]) {
    if (Math.abs(p)<1e-9) {if(q<0)return null;continue;}
    const t=q/p;
    if(p<0)low=Math.max(low,t);else high=Math.min(high,t);
    if(low>=high)return null;
  }
  return [lerp(a,b,low),lerp(a,b,high)];
}

export function pickStraightOutline(paths:readonly SourceScenePath[], point:Point2D, box:SceneRect, radiusPt:number):SelectedOutline {
  if(!insidePlan(point,box))throw new Error('Choose an outline inside the calibrated area.');
  const picks:Piece[]=[];
  for(const p of paths) {
    if(!p.paintingOp.includes('stroke')||p.dashArray?.length)continue;
    const b=p.bounds;
    if(point.x<b.x-radiusPt||point.x>b.x+b.width+radiusPt||point.y<b.y-radiusPt||point.y>b.y+b.height+radiusPt)continue;
    p.subpaths.forEach((s,sidx)=>{
      let previous:Point2D|undefined, first:Point2D|undefined;
      s.operations.forEach((op,idx)=>{
        if(op.type==='move'){previous=first=op.point;return;}
        if(op.type==='curve'){previous=op.p3;return;}
        const end=op.type==='line'?op.point:first;
        if(previous&&end){
          const span=clipOutline([previous,end],box);
          if(span&&distance(...span)>=10){
            const d=pointSegmentDistance(point,span);
            if(d<=radiusPt)picks.push({id:`${p.id}/${sidx}/${idx}`,span,layer:p.layerName,distance:d});
          }
        }
        previous=end;
      });
    });
  }
  picks.sort((a,b)=>a.distance-b.distance||a.id.localeCompare(b.id));
  const seed=picks[0];
  if(!seed)throw new Error('No eligible solid straight outline found. Zoom in and choose a drawn pipe edge.');
  const orient=(span:PlanSpan):PlanSpan=>distance(span[0],seed.span[0])<=distance(span[1],seed.span[0])?span:[span[1],span[0]];
  const band=picks.filter(other=>{
    const s=orient(other.span);
    // CAD PDFs can draw both sides of the same pen stroke. Treat only an
    // almost coincident, same-layer, like-ended band as one visible outline.
    return other.layer===seed.layer&&distance(s[0],seed.span[0])<=1.0&&distance(s[1],seed.span[1])<=1.0;
  });
  const ids=new Set(band.map(p=>p.id));
  if(picks.some(p=>!ids.has(p.id)&&p.distance-seed.distance<=.75)) {
    throw new Error('More than one outline is under the pointer. Zoom in and choose an unambiguous edge.');
  }
  const average=(i:0|1)=>band.reduce((sum,p)=>{
    const q=orient(p.span)[i];
    return {x:sum.x+q.x/band.length,y:sum.y+q.y/band.length};
  },{x:0,y:0});
  return {span:[average(0),average(1)],pieceIds:[...ids],bandCount:band.length,layer:seed.layer};
}

export function proposeStraightCenterline(a:SelectedOutline,b:SelectedOutline,box:SceneRect):StraightCenterline {
  if(a.pieceIds.some(id=>b.pieceIds.includes(id)))throw new Error('Choose two distinct pipe outlines.');
  if(a.layer&&b.layer&&a.layer!==b.layer)throw new Error('The selected outlines are on different source layers.');
  const as=clipOutline(a.span,box),bs=clipOutline(b.span,box);
  if(!as||!bs)throw new Error('Both drawn outlines must lie in the calibrated region.');
  const av=delta(...as),bv=delta(...bs),la=distance(...as),lb=distance(...bs);
  if(la<10||lb<10)throw new Error('Both drawn outlines must be long enough to support a straight span.');
  if(Math.abs(dot(av,bv))/(la*lb)<Math.cos(2*Math.PI/180))throw new Error('The selected outlines are not parallel enough for a straight centerline.');
  const u={x:av.x/la,y:av.y/la},normal={x:-u.y,y:u.x};
  const at=as.map(p=>dot(p,u)).sort((a,b)=>a-b),bt=bs.map(p=>dot(p,u)).sort((a,b)=>a-b);
  const lo=Math.max(at[0],bt[0]),hi=Math.min(at[1],bt[1]);
  if(hi-lo<10)throw new Error('The drawn outlines do not overlap far enough.');
  const atT=(s:PlanSpan,t:number)=>lerp(...s,(t-dot(s[0],u))/dot(delta(...s),u));
  const l:PlanSpan=[atT(as,lo),atT(as,hi)],r:PlanSpan=[atT(bs,lo),atT(bs,hi)];
  const widths=[dot(delta(l[0],r[0]),normal),dot(delta(l[1],r[1]),normal)];
  const gap=(Math.abs(widths[0])+Math.abs(widths[1]))/2;
  if(widths[0]*widths[1]<=0||gap<2||Math.abs(widths[0]-widths[1])/gap>0.05||hi-lo<2*gap) {
    throw new Error('The outlines cross, taper, or are too short relative to their separation.');
  }
  const span:PlanSpan=[lerp(l[0],r[0],.5),lerp(l[1],r[1],.5)];
  return {span,lengthPt:distance(...span),displayedGapPt:gap,outlines:[l,r]};
}
