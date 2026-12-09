import type { TextRun } from './content.js';

/** Measured source-run geometry, already projected to visual top-left space.
 * No synthetic per-character advances. Only adjacent small numeric scripts
 * with explicit baseline displacement are interpreted as super/subscript. */
export interface MeasuredCellRun {
 text:string; x:number; width:number; baseline:number; fontHeight:number;
 leadingSpace?:boolean; trailingSpace?:boolean;
}
type Script='super'|'sub';
export function composeMeasuredCell(input:readonly MeasuredCellRun[]):{text:string;runs:TextRun[]}{
 const values=input.filter(v=>v.text.trim()).slice();
 const scripts=new Map<MeasuredCellRun,{base:MeasuredCellRun;script:Script}>();
 const byX=values.slice().sort((a,b)=>a.x-b.x||b.fontHeight-a.fontHeight||a.baseline-b.baseline);
 for(let i=0;i<byX.length;i++){
  const r=byX[i];if(!/^[+\-−0-9]+$/u.test(r.text.trim()))continue;
  let best:MeasuredCellRun|undefined,score=Infinity;
  for(let j=i-1;j>=0;j--){
   const b=byX[j],h=b.fontHeight,gap=r.x-b.x-b.width,rise=b.baseline-r.baseline;
   if(h<=0||r.fontHeight>h*.8||r.fontHeight<h*.3||Math.abs(rise)<h*.2||Math.abs(rise)>h*.85||
     gap<-.2*h||gap>.4*h||!/[\p{L}\p{N})\]]$/u.test(b.text.trim()))continue;
   const s=Math.abs(gap)/h+Math.abs(Math.abs(rise)/h-.4);
   if(s<score){best=b;score=s;}
  }
  if(best)scripts.set(r,{base:best,script:best.baseline>r.baseline?'super':'sub'});
 }
 // A script cannot itself anchor another script. Retain questionable runs
 // as ordinary measured text instead of chaining inferred notation.
 for(const [r,s] of scripts)if(scripts.has(s.base))scripts.delete(r);
 const rows:{anchor:MeasuredCellRun;items:MeasuredCellRun[]}[]=[];
 const normal=values.filter(r=>!scripts.has(r)).sort((a,b)=>a.baseline-b.baseline||a.x-b.x);
 const owner=new Map<MeasuredCellRun,typeof rows[number]>();
 for(const r of normal){
  let row=rows.at(-1);
  if(!row||Math.abs(r.baseline-row.anchor.baseline)>.25*Math.max(r.fontHeight,row.anchor.fontHeight)){
   row={anchor:r,items:[]};rows.push(row);
  }
  row.items.push(r);owner.set(r,row);
 }
 for(const [r,s] of scripts)owner.get(s.base)?.items.push(r);
 const runs:TextRun[]=[];
 for(const [i,row] of rows.entries()){
  if(i)runs.push({text:'\n'});
  const ordered=row.items.sort((a,b)=>a.x-b.x||a.baseline-b.baseline);
  let prev:MeasuredCellRun|undefined;
  for(const r of ordered){
   const script=scripts.get(r);
   if(prev&&!script&&(prev.trailingSpace||r.leadingSpace||r.x-prev.x-prev.width>.12*Math.max(r.fontHeight,prev.fontHeight)))runs.push({text:' '});
   runs.push({text:r.text.trim(),...(script?{script:script.script}:{})});
   prev=r;
  }
 }
 return {text:runs.map(r=>r.text).join(''),runs};
}
