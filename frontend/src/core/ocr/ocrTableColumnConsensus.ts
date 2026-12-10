/**
 * Corroborate complete row witnesses only after the measured-grid path fails.
 * Sort the observations before clustering so source paint order cannot decide
 * which competing layout wins. Store bounds and sums rather than retaining
 * every pair of previously compared row edges.
 */
export interface ColumnWitnessCell {row:number;x:number;width:number;span:number}
interface WitnessGroup {min:number[];max:number[];sum:number[];count:number}
export function corroboratedColumnEdges(cells:readonly ColumnWitnessCell[],tolerance:number):number[]|undefined{
 if(!Number.isFinite(tolerance)||tolerance<0)return;
 const rows=new Map<number,ColumnWitnessCell[]>();
 for(const cell of cells){
  const row=rows.get(cell.row);
  if(row)row.push(cell);else rows.set(cell.row,[cell]);
 }
 const witnesses:number[][]=[];
 for(const row of rows.values()){
  const ordered=row.slice().sort((a,b)=>a.x-b.x||a.width-b.width);
  if(ordered.length<2||ordered.some(c=>c.span!==1||!Number.isFinite(c.x)||!Number.isFinite(c.width)||c.width<=0))continue;
  const edges=[ordered[0].x];let valid=true;
  for(const c of ordered){
   if(Math.abs(c.x-edges[edges.length-1])>tolerance||c.x+c.width<=edges[edges.length-1]){valid=false;break;}
   edges.push(c.x+c.width);
  }
  if(valid)witnesses.push(edges);
 }
 witnesses.sort((a,b)=>a.length-b.length||lexicographic(a,b));
 const groups:WitnessGroup[]=[];
 for(const w of witnesses){
  const group=groups.find(g=>g.min.length===w.length&&w.every((v,i)=>Math.max(g.max[i],v)-Math.min(g.min[i],v)<=tolerance));
  if(group){
   group.count++;
   w.forEach((v,i)=>{group.min[i]=Math.min(group.min[i],v);group.max[i]=Math.max(group.max[i],v);group.sum[i]+=v;});
  }else groups.push({min:w.slice(),max:w.slice(),sum:w.slice(),count:1});
 }
 groups.sort((a,b)=>b.count-a.count);
 const best=groups[0];
 // A plurality is not sufficient when competing complete layouts exist.
 if(!best||best.count<2||best.count*2<=witnesses.length)return;
 return best.sum.map(value=>value/best.count);
}
function lexicographic(a:readonly number[],b:readonly number[]):number{
 for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]-b[i];
 return 0;
}
/** Nearest sorted measured edge; ties choose the lower edge as before. */
export function nearestColumnEdge(edges:readonly number[],value:number):number{
 let lo=0,hi=edges.length-1;
 while(lo<hi){const mid=Math.floor((lo+hi)/2);if(edges[mid]<value)lo=mid+1;else hi=mid;}
 return lo>0&&Math.abs(edges[lo-1]-value)<=Math.abs(edges[lo]-value)?lo-1:lo;
}
