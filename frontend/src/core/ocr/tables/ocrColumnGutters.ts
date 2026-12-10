export interface HorizontalTextInterval {x:number;width:number}
export interface ColumnBoundary {xMin:number;xMax:number}
/** One separator per connected empty interval. Sorting/union of measured
 * text footprints avoids treating many endpoints within one whitespace
 * corridor as different columns. Require independently supporting rows on
 * both sides; never cut a measured text interval. */
export function measuredColumnGutters(rows:readonly (readonly HorizontalTextInterval[])[],minGutterWidth:number):ColumnBoundary[]{
 if(!Number.isFinite(minGutterWidth)||minGutterWidth<=0)return [];
 const finite=(v:HorizontalTextInterval)=>Number.isFinite(v.x)&&Number.isFinite(v.width)&&v.width>0&&Number.isFinite(v.x+v.width);
 const intervals=rows.flatMap(row=>row.filter(finite).map(v=>({lo:v.x,hi:v.x+v.width}))).sort((a,b)=>a.lo-b.lo||a.hi-b.hi);
 if(!intervals.length)return [];
 const occupied:{lo:number;hi:number}[]=[];
 for(const next of intervals){
  const last=occupied.at(-1);
  if(last&&next.lo<=last.hi)last.hi=Math.max(last.hi,next.hi);
  else occupied.push({...next});
 }
 const extents=rows.flatMap(row=>{
  const valid=row.filter(finite);
  if(!valid.length)return [];
  return [{lo:Math.min(...valid.map(v=>v.x)),hi:Math.max(...valid.map(v=>v.x+v.width))}];
 });
 const support=Math.max(2,Math.ceil(rows.length*.5)),splits:number[]=[];
 for(let i=1;i<occupied.length;i++){
  const lo=occupied[i-1].hi,hi=occupied[i].lo;
  if(hi-lo<minGutterWidth)continue;
  const midpoint=(lo+hi)/2;
  let supporting=0;
  for(const row of extents)if(row.lo<midpoint&&row.hi>midpoint)supporting++;
  if(supporting>=support)splits.push(midpoint);
 }
 if(!splits.length)return [];
 const edges=[occupied[0].lo,...splits,occupied.at(-1)!.hi];
 return edges.slice(1).map((xMax,i)=>({xMin:edges[i],xMax}));
}
