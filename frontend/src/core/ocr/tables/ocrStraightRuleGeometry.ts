import { detectRasterLines, type RasterInput, type SourceLine } from '../../../../packages/table-pro/src/reconstruction.js';
import type { PdfRect } from '../types';
import { partitionRuledComponents } from '../../../../packages/table-pro/src/ruledComponents.js';

export const MAX_STRAIGHT_RULE_PIXELS = 8_000_000;

interface PixelRuleBand { horizontal:boolean; acrossStart:number; acrossEnd:number; alongStart:number; alongEnd:number }

// Keep native resolution for thin rules on wide crops. Adjacent scans of one
// solid printed stroke are one axis, not a series of fake rows/columns.
function basicRuleBands(raster: RasterInput): PixelRuleBand[] {
  if (raster.width * raster.height > MAX_STRAIGHT_RULE_PIXELS) return [];
  const lines=detectRasterLines({...raster,bounds:undefined});
  const bands:PixelRuleBand[]=[];
  for(const horizontal of [true,false]){
    const groups=new Map<number,PixelRuleBand[]>();
    for(const line of lines){
      if(horizontal ? line.y1!==line.y2 : line.x1!==line.x2)continue;
      const across=horizontal?line.y1:line.x1;
      const alongStart=horizontal?line.x1:line.y1,alongEnd=horizontal?line.x2:line.y2;
      const neighbors=[...(groups.get(across)??[]),...(groups.get(across-1)??[])];
      const existing=neighbors.find(b=> Math.min(alongEnd,b.alongEnd)-Math.max(alongStart,b.alongStart)
        >= .7*Math.min(alongEnd-alongStart,b.alongEnd-b.alongStart));
      const band=existing??{horizontal,acrossStart:across,acrossEnd:across,alongStart,alongEnd};
      if(existing){
        band.acrossEnd=across;
        band.alongStart=Math.min(band.alongStart,alongStart);
        band.alongEnd=Math.max(band.alongEnd,alongEnd);
      }else bands.push(band);
      const group=groups.get(across)??[];
      if(!group.includes(band)){group.push(band);groups.set(across,group);}
      groups.delete(across-2);
    }
  }
  // Broad solid fills do not establish a narrow rule.
  return bands.filter(b=>b.acrossEnd-b.acrossStart+1<=Math.max(8,Math.min(raster.width,raster.height)*.016));
}

/** A short printed frame can be below the whole-page vertical scan's
 * minimum length, even when its horizontal rules are clearly observed.
 * Reuse the same detector on only corroborated local frames; require the
 * existing full-frame evidence, and keep the original raster unchanged. */
/** Cluster observed horizontal-rule endpoints within the analysis sampling
 * precision, not exact equality. Each frame still needs independent vertical
 * evidence before any editable topology is published. */
export function groupLocalRuleFrames(bands:readonly PixelRuleBand[],width:number,minimum:number){
  const tolerance=Math.max(2,Math.ceil(width*.001));
  type Frame={start:number;end:number;bands:PixelRuleBand[]};
  const buckets=new Map<number,Frame[]>();
  const groups:Frame[]=[];
  for(const band of [...bands].sort((a,b)=>a.alongStart-b.alongStart||a.alongEnd-b.alongEnd||a.acrossStart-b.acrossStart)){
    if(!band.horizontal)continue;
    const key=Math.floor(band.alongStart/tolerance);
    const candidates=[...(buckets.get(key-1)??[]),...(buckets.get(key)??[]),...(buckets.get(key+1)??[])];
    const group=candidates.find(g=>Math.abs(band.alongStart-g.start)<=tolerance&&Math.abs(band.alongEnd-g.end)<=tolerance);
    if(group){group.bands.push(band);continue;}
    const next={start:band.alongStart,end:band.alongEnd,bands:[band]};
    groups.push(next);const bucket=buckets.get(key)??[];bucket.push(next);buckets.set(key,bucket);
  }
  const frames:Frame[]=[];
  const emit=(group:PixelRuleBand[])=>{
    if(group.length<3)return;
    const start=Math.min(...group.map(b=>b.alongStart)),end=Math.max(...group.map(b=>b.alongEnd));
    frames.push({bands:group,start,end});
  };
  for(const {bands:members} of groups){
    let group:PixelRuleBand[]=[];
    const ordered=members.sort((a,b)=>a.acrossStart-b.acrossStart);
    for(const [i,b] of ordered.entries()){
      const previous=group.at(-1),earlier=group.at(-2),next=ordered[i+1];
      const gap=previous?b.acrossStart-previous.acrossStart:0;
      const before=previous&&earlier?previous.acrossStart-earlier.acrossStart:0;
      const after=next?next.acrossStart-b.acrossStart:0;
      if(previous&&(b.acrossStart-previous.acrossEnd>=minimum||(before>0&&after>0&&gap>2.2*Math.max(before,after)))){emit(group);group=[];}
      group.push(b);
    }
    emit(group);
  }
  return frames;
}

export function findStraightRuleBands(raster:RasterInput):PixelRuleBand[]{
 const bands=basicRuleBands(raster);
 if(!bands.length||bands.length>6000)return bands;
 const {width,height}=raster,channels=raster.channels??1;
 const minimum=Math.max(12,Math.ceil(height*.12));
 const tol=1.6,full={x:0,y:0,width,height};
 const established=partitionRuledComponents(straightRuleLines(bands,width,height,full),tol).filter(component=>{
  const {x,y}=straightRuleAxes(component.lines,tol);
  return isBoundedStraightRuleGrid(component.lines,tol)&&hasStraightRuleEvidence(component.lines,x,y,component.region,tol);
 });
 const candidates=bands.filter(b=>b.horizontal&&!established.some(({region:r})=>b.alongStart>=r.x-tol&&b.alongEnd<=r.x+r.width+tol&&b.acrossStart>=r.y-tol&&b.acrossEnd<=r.y+r.height+tol));
 const added:PixelRuleBand[]=[];let budget=width*height;
 for(const {bands:group,start,end} of groupLocalRuleFrames(candidates,width,minimum)){
  const top=Math.min(...group.map(b=>b.acrossStart)),bottom=Math.max(...group.map(b=>b.acrossEnd))+1;
  if(bottom-top>=minimum||bottom-top<12)continue;
  const pad=Math.max(...group.map(b=>b.acrossEnd-b.acrossStart+1));
  const x0=Math.max(0,start-pad),x1=Math.min(width,end+pad);
  const y0=Math.max(0,top-pad),y1=Math.min(height,bottom+pad),w=x1-x0,h=y1-y0;
  // At most one additional page's worth of local pixels.
  if(w<2||h<2||w*h>budget)continue;
  budget-=w*h;
  const pixels=new Uint8ClampedArray(w*h*channels);
  for(let y=0;y<h;y++)for(let x=0;x<w*channels;x++)pixels[y*w*channels+x]=raster.pixels[((y+y0)*width+x0)*channels+x];
  const local=basicRuleBands({...raster,width:w,height:h,pixels,bounds:undefined});
  const vertical=local.filter(b=>!b.horizontal).map(b=>({...b,acrossStart:b.acrossStart+x0,acrossEnd:b.acrossEnd+x0,alongStart:b.alongStart+y0,alongEnd:b.alongEnd+y0}));
  const horizontal=group;
  const rect={x:start,y:top,width:end-start,height:bottom-top};
  const lines=straightRuleLines([...horizontal,...vertical],width,height,full),{x,y}=straightRuleAxes(lines,tol);
  if(!isBoundedStraightRuleGrid(lines,tol)||!hasStraightRuleEvidence(lines,x,y,rect,tol))continue;
  for(const b of vertical)if(![...bands,...added].some(a=>!a.horizontal&&a.acrossStart<=b.acrossEnd&&a.acrossEnd>=b.acrossStart&&a.alongStart<=b.alongEnd&&a.alongEnd>=b.alongStart))added.push(b);
 }
 // Re-scan established physical frames for internal rules shorter than the
 // page-relative minimum. Accept only new axes whose ends join measured
 // horizontal rules; preserve merged headers and all original axes.
 for(const {region,lines:existing} of established){
  const {x:oldX,y:oldY}=straightRuleAxes(existing,tol);
  const x0=Math.max(0,Math.floor(region.x)-2),x1=Math.min(width,Math.ceil(region.x+region.width)+2);
  const y0=Math.max(0,Math.floor(region.y)-2),y1=Math.min(height,Math.ceil(region.y+region.height)+2),w=x1-x0,h=y1-y0;
  if(w<2||h<2||w*h>budget)continue;
  budget-=w*h;
  const pixels=new Uint8ClampedArray(w*h*channels);
  for(let row=0;row<h;row++)for(let col=0;col<w*channels;col++)pixels[row*w*channels+col]=raster.pixels[((row+y0)*width+x0)*channels+col];
  const vertical=basicRuleBands({...raster,width:w,height:h,pixels,bounds:undefined}).filter(b=>!b.horizontal).map(b=>({...b,acrossStart:b.acrossStart+x0,acrossEnd:b.acrossEnd+x0,alongStart:b.alongStart+y0,alongEnd:b.alongEnd+y0}));
  const candidates=vertical.filter(b=>{
   const at=(b.acrossStart+b.acrossEnd+1)/2;
   if(at<=oldX[0]+tol||at>=oldX.at(-1)!-tol||oldX.some(x=>Math.abs(x-at)<=tol))return false;
   const joins=(end:number)=>oldY.some(y=>Math.abs(y-end)<=tol+1&&existing.some(l=>l.y1===l.y2&&Math.abs(l.y1-y)<=tol&&at>=Math.min(l.x1,l.x2)-tol&&at<=Math.max(l.x1,l.x2)+tol));
   return joins(b.alongStart)&&joins(b.alongEnd)&&b.alongEnd-b.alongStart>=Math.max(12,(oldY.at(-1)!-oldY[0])*.2);
  });
  if(!candidates.length)continue;
  const next=[...existing,...straightRuleLines(candidates,width,height,full)],{x,y}=straightRuleAxes(next,tol);
  if(!isBoundedStraightRuleGrid(next,tol)||!hasStraightRuleEvidence(next,x,y,region,tol))continue;
  added.push(...candidates);
 }
 return [...bands,...added];
}

export function straightRuleLines(bands:readonly PixelRuleBand[], width:number,height:number,bounds:PdfRect):SourceLine[]{
  const x=(v:number)=>bounds.x+v*bounds.width/width,y=(v:number)=>bounds.y+v*bounds.height/height;
  return bands.map(b=>{
    const middle=(b.acrossStart+b.acrossEnd+1)/2;
    return b.horizontal?{x1:x(b.alongStart),y1:y(middle),x2:x(b.alongEnd),y2:y(middle)}
      :{x1:x(middle),y1:y(b.alongStart),x2:x(middle),y2:y(b.alongEnd)};
  });
}

export function findStraightRuleLines(raster:RasterInput):SourceLine[]{
  const {width,height,bounds={x:0,y:0,width,height}}=raster;
  return straightRuleLines(findStraightRuleBands(raster),width,height,bounds);
}

/** Cap fallback reconstruction work before materializing logical cells. This
 * only bounds the extra raster pass; recognized text is still available. */
export function isBoundedStraightRuleGrid(lines: readonly SourceLine[], tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance <= 0 || lines.length > 6000) return false;
  const {x,y}=straightRuleAxes(lines,tolerance);
  return x.length >= 3 && y.length >= 3 && (x.length-1)*(y.length-1) <= 2500;
}

export function straightRuleAxes(lines:readonly SourceLine[],tolerance:number){
  const cluster=(coordinates:number[])=>{
    const groups:number[][]=[];
    for(const v of coordinates.sort((a,b)=>a-b)){
      const last=groups.at(-1);
      if(last&&v-last[0]<=tolerance)last.push(v);
      else groups.push([v]);
    }
    return groups.map(group=>group.reduce((sum,v)=>sum+v,0)/group.length);
  };
  return {x:cluster(lines.filter(l=>l.x1===l.x2).map(l=>l.x1)),
    y:cluster(lines.filter(l=>l.y1===l.y2).map(l=>l.y1))};
}

export function ruleCoverage(lines: readonly SourceLine[], horizontal: boolean, at: number,
  start: number, end: number, tolerance: number): number {
  if (end <= start) return 0;
  const intervals = lines.flatMap(line => {
    const normal1 = horizontal ? line.y1 : line.x1, normal2 = horizontal ? line.y2 : line.x2;
    if (Math.abs(normal1 - normal2) > tolerance || Math.abs((normal1 + normal2) / 2 - at) > tolerance) return [];
    const a = horizontal ? line.x1 : line.y1, b = horizontal ? line.x2 : line.y2;
    const left = Math.max(start, Math.min(a, b)), right = Math.min(end, Math.max(a, b));
    return right > left ? [{ left, right }] : [];
  }).sort((a, b) => a.left - b.left);
  let covered = 0, cursor = start;
  for (const { left, right } of intervals) {
    covered += Math.max(0, right - Math.max(cursor, left));
    cursor = Math.max(cursor, right);
  }
  return covered / (end - start);
}

/** A coherent printed outer frame plus repeated crossing rules, not isolated
 * underlined text or an arbitrary selected rectangle. Short inner rules can
 * represent merged headings; absence of a full divider is not a grid failure. */
export function hasStraightRuleEvidence(lines: readonly SourceLine[], x: number[], y: number[],
  region: PdfRect, tolerance: number) {
  const x0 = x[0], x1 = x.at(-1)!, y0 = y[0], y1 = y.at(-1)!;
  if (x.length < 3 || y.length < 3 || (x1 - x0) < region.width * .5 || (y1 - y0) < region.height * .5) return false;
  return [ruleCoverage(lines, true, y0, x0, x1, tolerance), ruleCoverage(lines, true, y1, x0, x1, tolerance),
    ruleCoverage(lines, false, x0, y0, y1, tolerance), ruleCoverage(lines, false, x1, y0, y1, tolerance)]
    .every(coverage => coverage >= .75)
    && x.slice(1,-1).every(at => ruleCoverage(lines, false, at, y0, y1, tolerance) >= .2)
    && y.slice(1,-1).every(at => ruleCoverage(lines, true, at, x0, x1, tolerance) >= .2);
}
