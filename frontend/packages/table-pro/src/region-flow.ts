import type {PointRect,PointTableLayout,TableDraw,PageBasis} from './overlay-sdk.js';
export interface TableRegion {pageId:string;pageIndex:number;rect:PointRect;basis:PageBasis}
export interface RegionFragment {region:TableRegion;startPt:number;endPt:number;headerPt:number;scale:number;draw:TableDraw[];heightPt:number}
export interface RegionFlow {fragments:RegionFragment[];remainingFromPt:number|null;warnings:string[]}
const EPS=1e-6;
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
/** Keep source geometry stable across unequal regions; width-fit is a uniform
 * per-fragment scale, not an independent reflow that might duplicate text. */
export function flowTableIntoRegions(layout:PointTableLayout,regions:readonly TableRegion[],options:{repeatHeaders?:boolean}={}):RegionFlow{
 const warnings=[...layout.warnings],fragments:RegionFragment[]=[];let start=0;
 const rows=[0];for(const h of layout.rowsPt)rows.push(rows.at(-1)!+h);
 const rowBreaks=rows.filter(y=>!layout.cells.some(c=>c.y<y-EPS&&c.y+c.height>y+EPS));
 const intervals=layout.draw.filter((d):d is Extract<TableDraw,{kind:'text'}>=>d.kind==='text').map(d=>[d.lineTopPt,d.lineBottomPt] as const).sort((a,b)=>a[0]-b[0]);
 const union:number[][]=[];for(const [a,b] of intervals){const last=union.at(-1);if(last&&a<last[1]-EPS)last[1]=Math.max(last[1],b);else union.push([a,b]);}
 for(const region of regions){if(start>=layout.heightPt-EPS)break;
  const {width,height}=region.rect;if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0){warnings.push(`Skipped empty placement region ${region.pageId}`);continue;}
  let scale=Math.min(1,width/layout.widthPt);let capacity=height/scale;
  let header=options.repeatHeaders!==false&&start>=layout.headerHeightPt-EPS&&start>EPS?layout.headerHeightPt:0;
  // If one source text band cannot fit even without a repeated header, fit the whole band uniformly.
  const nextBand=union.find(([a,b])=>b>start+EPS&&a<start+capacity-EPS);
  if(header>=capacity-EPS||(nextBand&&nextBand[1]-start>capacity-header&&nextBand[1]-start<=capacity))header=0;
  let max=Math.min(layout.heightPt,start+capacity-header);
  let crossing=union.find(([a,b])=>a<max-EPS&&b>max+EPS);
  const safe=(v:number)=>v>start+EPS&&!union.some(([a,b])=>a<v-EPS&&b>v+EPS);
  let end=max;
  if(max<layout.heightPt-EPS){const rowsHere=rowBreaks.filter(v=>v<=max+EPS&&safe(v)&&!(start===0&&v===layout.headerHeightPt));
   if(rowsHere.length)end=rowsHere.at(-1)!;
   else if(crossing&&safe(crossing[0]))end=crossing[0];
   else if(crossing){header=0;end=crossing[1];scale=Math.min(scale,height/(end-start));capacity=height/scale;warnings.push(`Oversized text band fitted within ${region.pageId}.`);}
  }
  if(end<=start+EPS)continue;
  const draw=[...(header?sliceDraw(layout.draw,0,header,0):[]),...sliceDraw(layout.draw,start,end,header)];
  fragments.push({region,startPt:start,endPt:end,headerPt:header,scale,draw,heightPt:(end-start+header)*scale});start=end;
 }
 if(start<layout.heightPt-EPS)warnings.push('Additional placement regions or continuation pages are needed for remaining table content.');
 return {fragments,remainingFromPt:start<layout.heightPt-EPS?start:null,warnings};
}
/** Clip vector fills and edges; text bands are assigned once to a safe interval.
 * Repeated headers are derived drawing operations, not duplicated model cells. */
function sliceDraw(draw:readonly TableDraw[],start:number,end:number,offset:number):TableDraw[]{const out:TableDraw[]=[];const y=(n:number)=>n-start+offset;
 for(const d of draw){if(d.kind==='fill'){const a=Math.max(start,d.rect.y),b=Math.min(end,d.rect.y+d.rect.height);if(b>a+EPS)out.push({...d,rect:{...d.rect,y:y(a),height:b-a}});}
 else if(d.kind==='text'){if(d.lineTopPt>=start-EPS&&d.lineTopPt<end-EPS)out.push({...d,at:{...d.at,y:y(d.at.y)},lineTopPt:y(d.lineTopPt),lineBottomPt:y(d.lineBottomPt)});}
 else if(Math.abs(d.from.y-d.to.y)<EPS){if(d.from.y>=start-EPS&&d.from.y<=end+EPS)out.push({...d,from:{...d.from,y:y(d.from.y)},to:{...d.to,y:y(d.to.y)}});}
 else {const lo=Math.min(d.from.y,d.to.y),hi=Math.max(d.from.y,d.to.y),a=Math.max(start,lo),b=Math.min(end,hi);if(b>a+EPS){const at=(v:number)=>({x:d.from.x+(d.to.x-d.from.x)*(v-d.from.y)/(d.to.y-d.from.y),y:y(v)});out.push({...d,from:at(a),to:at(b)});}}
 }return out;}
/** Supply additional fresh-page slots as a host policy, never overwrite unrelated PDF content. */
export function flowWithContinuation(layout:PointTableLayout,regions:readonly TableRegion[],next:(index:number)=>TableRegion|null,maxPages=1000):RegionFlow{
 const all=[...regions];let result=flowTableIntoRegions(layout,all);for(let i=0;result.remainingFromPt!==null&&i<maxPages;i++){const region=next(i);if(!region)break;const previous=result.remainingFromPt;all.push(region);result=flowTableIntoRegions(layout,all);if(result.remainingFromPt!==null&&result.remainingFromPt<=previous+EPS)break;}return result;
}
