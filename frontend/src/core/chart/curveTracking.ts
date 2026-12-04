import type { Point } from './manualChart';
import type { Segment, VectorCurve } from './vectorChart';

type Track={points:Point[];segments:Segment[];lastColumn:number;velocity:number;gaps:number};
export type TraceOptions={bridgeGaps?:boolean;maxGap?:number};
/** Track column observations using predicted tangent, not ordinate sorting.
 * A merged observation at an intersection is not assigned to either branch
 * if two established tracks compete; they may resume after the crossing. */
export function associateTracks(columns:Point[][],width:number,height:number,options:TraceOptions={}):Track[]{
 const tracks:Track[]=[];
 let active:Track[]=[];
 const maxGap=Math.min(64,Math.max(2,options.maxGap??Math.round(width*.012)));
 for(let col=0;col<columns.length;col++){
  const obs=columns[col];
  active=active.filter(t=>col-t.lastColumn<=maxGap+1);
  const proposals:{t:Track;i:number;cost:number}[]=[];
  for(const t of active){
   const last=t.points[t.points.length-1],dx=col-t.lastColumn;
   const predicted=last.y+t.velocity*dx;
   for(let i=0;i<obs.length;i++){
    const residual=Math.abs(obs[i].y-predicted)*height;
    const delta=Math.abs(obs[i].y-last.y)*height;
    if(residual>Math.max(3,dx*.7)||delta>Math.max(8,dx*6))continue;
    const cost=residual+(t.points.length<3?1:0)+.08*(dx-1);
    proposals.push({t,i,cost});
   }
  }
  proposals.sort((a,b)=>a.cost-b.cost);
  const assigned=new Set<Track>(),used=new Set<number>(),ambiguous=new Set<number>();
  for(const p of proposals){
   const other=proposals.find(q=>q.i===p.i&&q.t!==p.t&&q.t.points.length>=3&&p.t.points.length>=3&&Math.abs(q.cost-p.cost)<1.25&&Math.abs(q.t.velocity-p.t.velocity)*height>.2);
   if(other)ambiguous.add(p.i);
  }
  for(const p of proposals){
   if(assigned.has(p.t)||used.has(p.i)||ambiguous.has(p.i))continue;
   const t=p.t,last=t.points[t.points.length-1],point=obs[p.i],dx=col-t.lastColumn;
   if(dx===1||options.bridgeGaps){t.segments.push({kind:'line',a:last,b:point,...(dx>1?{estimated:true}:{})});}
   if(dx>1)t.gaps++;
   const slope=(point.y-last.y)/dx;
   t.velocity=t.points.length<2?slope:.65*t.velocity+.35*slope;
   t.points.push(point);t.lastColumn=col;assigned.add(t);used.add(p.i);
  }
  for(let i=0;i<obs.length;i++)if(!used.has(i)&&!ambiguous.has(i)){const t:Track={points:[obs[i]],segments:[],lastColumn:col,velocity:0,gaps:0};tracks.push(t);active.push(t);}
 }
 return tracks.filter(t=>t.points.length>=3&&t.segments.length>0);
}
export function tracksToCurves(tracks:Track[],color:string):VectorCurve[]{
 return tracks.map((t,i)=>({id:'raster-'+color+'-'+(i+1),color,segments:t.segments,gaps:t.gaps,source:'raster'}));
}
