/**
 * Independent row corroboration, used only after the full measured-grid
 * solution fails. A row with a gap or overlapping cells is not a complete
 * witness. Distinct complete row witnesses must agree; ties are unresolved.
 * No text, cell width guess or arbitrary winning row enters this decision.
 */
export interface ColumnWitnessCell {row:number;x:number;width:number;span:number}
export function corroboratedColumnEdges(cells:readonly ColumnWitnessCell[],tolerance:number):number[]|undefined{
 const rows=new Map<number,ColumnWitnessCell[]>();
 for(const cell of cells){
  const row=rows.get(cell.row);
  if(row)row.push(cell);else rows.set(cell.row,[cell]);
 }
 const witnesses:number[][]=[];
 for(const row of rows.values()){
  const ordered=row.slice().sort((a,b)=>a.x-b.x);
  if(ordered.length<2||ordered.some(c=>c.span!==1))continue;
  const edges=[ordered[0].x];let valid=true;
  for(const c of ordered){
   if(Math.abs(c.x-edges[edges.length-1])>tolerance){valid=false;break;}
   edges.push(c.x+c.width);
  }
  if(valid)witnesses.push(edges);
 }
 const groups:number[][][]=[];
 for(const w of witnesses){
  const group=groups.find(g=>g.every(other=>other.length===w.length&&other.every((x,i)=>Math.abs(x-w[i])<=tolerance)));
  if(group)group.push(w);else groups.push([w]);
 }
 groups.sort((a,b)=>b.length-a.length);
 const best=groups[0];
 if(!best||best.length<2||groups[1]?.length===best.length)return;
 return best[0].map((_,i)=>best.reduce((sum,row)=>sum+row[i],0)/best.length);
}
