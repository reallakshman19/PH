import type {PdfRect} from '../ocr/types';

type RunBox={box:PdfRect;height:number;baseline:number};
const right=(r:PdfRect)=>r.x+r.width;

/** A repeated physical gap between wide measured runs is a column boundary
 * even when the gap is narrower than the generic two-font-size word gap.
 * Only adjacent runs in the supported vertical band can be separated. */
export function persistentNativeGutter(rows:readonly (readonly RunBox[])[]){
 const gaps=rows.flatMap(row=>{
  const sorted=[...row].sort((a,b)=>a.box.x-b.box.x);
  return sorted.slice(1).flatMap((b,i)=>{
   const a=sorted[i],size=Math.max(a.height,b.height),lo=right(a.box),hi=b.box.x;
   return size>0&&a.box.width>=8*size&&b.box.width>=8*size&&hi-lo>=size
    ?[{lo,hi,y:a.baseline,size}]:[];
  });
 });
 const bands=gaps.flatMap(g=>{
  const center=(g.lo+g.hi)/2;
  // Extend a witnessed gutter through staggered body baselines, not across
  // a spanning run. This also separates a short heading next to wide prose.
  const groups:{y:number;size:number}[][]=[];
  let group:{y:number;size:number}[]=[];
  for(const row of rows){
   if(!row.length)continue;
   const broad=row.filter(p=>p.height>0&&p.box.width>=8*p.height);
   if(broad.some(p=>p.box.x<center&&right(p.box)>center)){
    if(group.length)groups.push(group);group=[];continue;
   }
   if(!broad.length)continue;
   const y=row[0].baseline,size=Math.max(...row.map(p=>p.height)),last=group.at(-1);
   if(last&&y-last.y>3*Math.max(size,last.size)){groups.push(group);group=[];}
   group.push({y,size});
  }
  if(group.length)groups.push(group);
  return groups.flatMap(group=>{
   const top=group[0].y,bottom=group.at(-1)!.y;
   const matching=gaps.filter(h=>h.lo<=center&&h.hi>=center&&h.y>=top&&h.y<=bottom);
   return new Set(matching.map(h=>h.y)).size>=3?[{center,top:top-group[0].size,bottom:bottom+group.at(-1)!.size}]:[];
  });
 });
 return (a:RunBox,b:RunBox)=>bands.some(g=>a.baseline>=g.top&&a.baseline<=g.bottom&&right(a.box)<=g.center&&b.box.x>=g.center);
}
