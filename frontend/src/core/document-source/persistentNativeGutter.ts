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
  const center=(g.lo+g.hi)/2,matching=gaps.filter(h=>h.lo<=center&&h.hi>=center).sort((a,b)=>a.y-b.y);
  const groups:typeof matching[]=[];
  for(const h of matching){const last=groups.at(-1);if(last&&h.y-last.at(-1)!.y<=3*Math.max(h.size,last.at(-1)!.size))last.push(h);else groups.push([h]);}
  return groups.flatMap(group=>new Set(group.map(h=>h.y)).size>=3?[{center,top:group[0].y-2*group[0].size,bottom:group.at(-1)!.y+2*group.at(-1)!.size}]:[]);
 });
 return (a:RunBox,b:RunBox)=>bands.some(g=>a.baseline>=g.top&&a.baseline<=g.bottom&&right(a.box)<=g.center&&b.box.x>=g.center);
}
