/** A spanning physical cell provides a total row-height measurement.
 * Infer an unmeasured row only when all other members are measured and
 * independent applicable constraints agree; never divide an unknown span
 * into arbitrary equal rows or shrink measured rows. */
export interface RowHeightSpan {row:number;span:number;height:number}
export function recoverMeasuredRowHeights(heights:Float64Array,spans:readonly RowHeightSpan[],tolerance=.05):void{
 const proposals=new Map<number,number[]>();
 for(const s of spans){
  if(!Number.isSafeInteger(s.row)||!Number.isSafeInteger(s.span)||s.row<0||s.span<2||s.row+s.span>heights.length||!Number.isFinite(s.height)||s.height<=0)continue;
  let sum=0,unknown=-1,ambiguous=false;
  for(let r=s.row;r<s.row+s.span;r++){
   if(heights[r]>0){sum+=heights[r];continue;}
   if(unknown!==-1){ambiguous=true;break;}unknown=r;
  }
  const residual=s.height-sum;
  if(ambiguous||unknown===-1||residual<=tolerance)continue;
  const group=proposals.get(unknown)??[];group.push(residual);proposals.set(unknown,group);
 }
 for(const [r,values] of proposals)if(Math.max(...values)-Math.min(...values)<=tolerance)heights[r]=Math.max(...values);
}
