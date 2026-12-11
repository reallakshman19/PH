import type {OcrAnyBlock,OcrTableBlock,PdfRect} from './types';
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const reading=(text:string)=>text.replace(/\s+/gu,' ').trim();
export function sameFootprint(a:PdfRect,b:PdfRect):boolean{
 if(!valid(a)||!valid(b))return false;
 const area=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 return area/Math.max(a.width*a.height,b.width*b.height)>=.8;
}
const isTable=(b:OcrAnyBlock):b is OcrTableBlock=>b.type==='table'&&!!b.rows?.length;
/** Only a unique, physically overlapping, cell-by-cell identical table can
 * be coalesced. Changed values, spans or competing owners remain editable
 * as separate evidence. Whitespace normalization never changes case, signs,
 * numerical precision or leading zeros. */
export function equivalentMixedTableOwners(native:readonly OcrAnyBlock[],raster:readonly OcrAnyBlock[]):Set<OcrAnyBlock>{
 const a=native.filter(isTable),b=raster.filter(isTable);
 const equivalent=(x:OcrTableBlock,y:OcrTableBlock)=>
  sameFootprint(x.bbox??x.rect,y.bbox??y.rect)&&x.rows.length===y.rows.length&&
  x.rows.every((row,i)=>row.cells.length===y.rows[i].cells.length&&row.cells.every((cell,j)=>{
   const other=y.rows[i].cells[j];
   return reading(cell.text)===reading(other.text)&&(cell.rowSpan??1)===(other.rowSpan??1)&&
    (cell.colSpan??1)===(other.colSpan??1)&&sameFootprint(cell.bbox,other.bbox);
  }));
 const candidates=new Map(b.map(table=>[table,a.filter(other=>equivalent(other,table))]));
 const counts=new Map<OcrTableBlock,number>();
 for(const matches of candidates.values())for(const table of matches)counts.set(table,(counts.get(table)??0)+1);
 return new Set([...candidates].filter(([,matches])=>matches.length===1&&counts.get(matches[0])===1).map(([table])=>table));
}
