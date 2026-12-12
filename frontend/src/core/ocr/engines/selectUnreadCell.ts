import type {CellInkEvidence} from '../tables/cellInk';
/** Select one still-unread measured cell with the least observed ink. Sparse
 * recognition can omit small isolated glyphs. Keep the existing multi-pass
 * budget bounded to one extra interior line read, not a pass per cell. */
export function selectUnreadCell(missing:readonly CellInkEvidence[],tolerance:number,width:number,height:number){
 if(!Number.isFinite(tolerance)||tolerance<0||!Number.isSafeInteger(width)||!Number.isSafeInteger(height))return;
 const inset=Math.ceil(tolerance);
 return missing.flatMap(cell=>{
  const b=cell.box;
  if(cell.kind!=='visible-ink'||!Number.isFinite(cell.darkCount)||cell.darkCount<=0||![b.x,b.y,b.width,b.height].every(Number.isFinite))return [];
  const left=Math.ceil(b.x)+inset,top=Math.ceil(b.y)+inset,right=Math.floor(b.x+b.width)-inset,bottom=Math.floor(b.y+b.height)-inset;
  if(left<0||top<0||right>width||bottom>height||right-left<4||bottom-top<4)return [];
  return [{cell,rectangle:{left,top,width:right-left,height:bottom-top}}];
 }).sort((a,b)=>a.cell.darkCount-b.cell.darkCount||a.rectangle.top-b.rectangle.top||a.rectangle.left-b.rectangle.left)[0];
}
