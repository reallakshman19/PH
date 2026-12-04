import { type ChartDraft, type Sample } from './manualChart';
import { evaluate,type VectorCurve } from './vectorChart';
import type { Point } from './manualChart';
export function appendPastedRows(d:ChartDraft,text:string,series:string,yAxis:'left'|'right'):ChartDraft{
 const rows=text.trim().split(/\r?\n/).map(line=>line.split('\t'));
 let id=d.samples.reduce((max,s)=>Math.max(max,s.id),0);
 const parse=(s:string)=>s.trim()===''||Number.isFinite(Number(s));
 const added:Sample[]=[];
 for(const row of rows){
  if(row.length!==2||!row.every(parse)||row.every(s=>!s.trim()))continue;
  added.push({id:++id,series,point:{x:0,y:0},located:false,overrideX:row[0].trim(),overrideY:row[1].trim(),yAxis,method:'manual'});
 }
 return added.length?{...d,samples:[...d.samples,...added]}:d;
}
export function bulkRows(d:ChartDraft,ids:ReadonlySet<number>,action:'delete'|'rename'|'reset',name=''):ChartDraft{
 return {...d,samples:action==='delete'?d.samples.filter(s=>!ids.has(s.id)):d.samples.map(s=>{
  if(!ids.has(s.id))return s;
  if(action==='rename')return {...s,series:name};
  if(s.located===false)return s;
  const next={...s};delete next.overrideX;delete next.overrideY;return next;
 })};
}
/** Nearest segment distance in display pixels; preserve exact geometry for queries. */
export function nearestCurve(curves:VectorCurve[],p:Point,width:number,height:number,radius=12):VectorCurve|undefined{
 let best=radius,found:VectorCurve|undefined;
 for(const curve of curves){
  for(const segment of curve.segments){
   const n=segment.kind==='cubic'?32:1;
   let a=evaluate(segment,0);
   for(let i=1;i<=n;i++){
    const b=evaluate(segment,i/n),dx=(b.x-a.x)*width,dy=(b.y-a.y)*height,px=(p.x-a.x)*width,py=(p.y-a.y)*height;
    const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy||1)));
    const dist=Math.hypot(px-t*dx,py-t*dy);
    if(dist<best){best=dist;found=curve;}
    a=b;
   }
  }
 }
 return found;
}
