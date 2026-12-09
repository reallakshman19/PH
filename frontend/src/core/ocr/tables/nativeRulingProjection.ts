import type { CadHarvestedPath, CadPathSubpath, Point2D } from '../../cad-geometry/types';
import type { SourceLine } from '../../../../packages/table-pro/src/reconstruction.js';
import type { PdfRect } from '../types';

type Bounds = { x0:number; y0:number; x1:number; y1:number };
/** Accept only a four-corner, axis-aligned rectangular contour, not a curve,
 * triangle, bow tie or arbitrary filled contour. Filled contours
 * close implicitly in PDF. Coordinate epsilon is for roundoff only. */
function rectangle(sub: CadPathSubpath): Bounds | undefined {
  if (sub.operations.some(op => op.type === 'curve')) return;
  const points = sub.points.filter((p,i,a) => i === 0 || p.x !== a[i-1].x || p.y !== a[i-1].y);
  if (points.length === 5 && points[0].x === points[4].x && points[0].y === points[4].y) points.pop();
  if (points.length !== 4 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return;
  const x0=Math.min(...points.map(p=>p.x)),x1=Math.max(...points.map(p=>p.x));
  const y0=Math.min(...points.map(p=>p.y)),y1=Math.max(...points.map(p=>p.y));
  const eps=1e-5;
  if (x1-x0<=eps || y1-y0<=eps) return;
  const corners=new Set<number>();
  for (let i=0;i<4;i++) {
    const p=points[i],q=points[(i+1)%4];
    if (Math.abs(p.x-q.x)>eps && Math.abs(p.y-q.y)>eps) return;
    const x=Math.abs(p.x-x0)<=eps?0:Math.abs(p.x-x1)<=eps?1:undefined;
    const y=Math.abs(p.y-y0)<=eps?0:Math.abs(p.y-y1)<=eps?1:undefined;
    if (x===undefined||y===undefined) return;
    corners.add(x+2*y);
  }
  return corners.size===4?{x0,y0,x1,y1}:undefined;
}
function contains(outer:Bounds,inner:Bounds) {
  return outer.x0<=inner.x0&&outer.y0<=inner.y0&&outer.x1>=inner.x1&&outer.y1>=inner.y1;
}
/** Positive-area overlap changes even-odd/nonzero fill semantics. Only
 * disjoint rectangular contours are independently interpretable. Sweep
 * x events over compressed y intervals; O(n log n), including dense PDFs.
 * Shared boundaries are not overlaps.
 */
function disjoint(bounds:readonly Bounds[]):boolean {
  if(bounds.length<2)return true;
  const ys=[...new Set(bounds.flatMap(b=>[b.y0,b.y1]))].sort((a,b)=>a-b);
  const index=new Map(ys.map((v,i)=>[v,i]));
  const max=new Int32Array(ys.length*4),lazy=new Int32Array(ys.length*4);
  const update=(node:number,lo:number,hi:number,from:number,to:number,delta:number):void=>{
    if(from<=lo&&hi<=to){max[node]+=delta;lazy[node]+=delta;return;}
    const mid=(lo+hi)>>1;
    if(from<=mid)update(node*2,lo,mid,from,to,delta);
    if(to>mid)update(node*2+1,mid+1,hi,from,to,delta);
    max[node]=lazy[node]+Math.max(max[node*2],max[node*2+1]);
  };
  const events=bounds.flatMap(b=>[{x:b.x0,delta:1,b},{x:b.x1,delta:-1,b}])
    .sort((a,b)=>a.x-b.x||a.delta-b.delta);
  for(const {delta,b} of events){
    update(1,0,ys.length-2,index.get(b.y0)!,index.get(b.y1)!-1,delta);
    if(max[1]>1)return false;
  }
  return true;
}
function fillRules(path:CadHarvestedPath,tolerance:number):SourceLine[] {
  if(path.fillAlpha===0||!path.subpaths.length)return [];
  const contours=path.subpaths.map(rectangle);
  if(contours.some(b=>!b))return [];
  const bounds=contours as Bounds[];
  if(!disjoint(bounds))return [];
  const clipBounds:Bounds[]=[];
  for(const clip of path.clips??[]){
    if(clip.subpaths.length!==1)return [];
    const b=rectangle(clip.subpaths[0]);
    if(!b)return [];
    clipBounds.push(b);
  }
  const lines:SourceLine[]=[];
  for(const b of bounds){
    // Do not treat partially clipped fills as measured full-length rules.
    if(clipBounds.some(clip=>!contains(clip,b)))continue;
    const w=b.x1-b.x0,h=b.y1-b.y0;
    // Geometric tolerance follows the existing Table Pro scale policy.
    if(Math.min(w,h)>2*tolerance||Math.max(w,h)<8*Math.min(w,h))continue;
    lines.push(w>h?{x1:b.x0,y1:(b.y0+b.y1)/2,x2:b.x1,y2:(b.y0+b.y1)/2}
      :{x1:(b.x0+b.x1)/2,y1:b.y0,x2:(b.x0+b.x1)/2,y2:b.y1});
  }
  return lines;
}

/** Table-specific projection of the common painted path evidence. Never
 * change CAD geometry or globally admit the outlines of filled rectangles.
 * Preserve existing stroked segments and derive at most one line per thin
 * filled contour; Table Pro remains responsible for topology and ownership. */
export function nativeRulingSegments(paths:readonly CadHarvestedPath[],region:PdfRect):SourceLine[] {
  const tolerance=Math.max(.25,Math.min(2,Math.min(region.width,region.height)*.003));
  const lines:SourceLine[]=[];
  const add=(a:Point2D,b:Point2D)=>{
    if(Math.hypot(b.x-a.x,b.y-a.y)>=.5)lines.push({x1:a.x,y1:a.y,x2:b.x,y2:b.y});
  };
  for(const path of paths) {
    if(path.paintingOp==='fill'||path.paintingOp==='fill-even-odd') {
      for(const line of fillRules(path,tolerance))lines.push(line);
      continue;
    }
    if(path.paintingOp==='clip-only'||path.strokeAlpha===0)continue;
    for(const sub of path.subpaths) {
      let first:Point2D|undefined,last:Point2D|undefined;
      for(const op of sub.operations) {
        if(op.type==='move')first=last=op.point;
        else if(op.type==='line'){if(last)add(last,op.point);last=op.point;}
        else if(op.type==='curve')last=op.p3;
        else if(op.type==='close'&&first&&last){add(last,first);last=first;}
      }
    }
  }
  return lines;
}
