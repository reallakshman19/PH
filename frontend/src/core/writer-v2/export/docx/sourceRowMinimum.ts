import type {PortableTableBlock,PortableTableBorder} from './types';
import {ptToDocxBorderSize} from './docxUnits';
/** Native PDF ruled rows are measured between border centerlines. Word adds
 * its collapsed border footprint to the row minimum. Subtract the witnessed
 * half-strokes, not text height. Never change authored or flowing rows,
 * ambiguous span-only rows, or the renderer's ability to expand content. */
export function sourceRowMinimum(block:PortableTableBlock,row:PortableTableBlock['rows'][number]){
 const height=row.minHeight;
 if(block.sourceWidth===undefined||height===undefined||!Number.isFinite(height)||height<=0)return height;
 const physical=row.cells.filter(cell=>!(cell.rowSpan&&cell.rowSpan>1)&&cell.style?.borders);
 if(!physical.length)return height;
 const border=(b:PortableTableBorder|undefined)=>b&&b.style!=='none'&&b.width!==undefined&&Number.isFinite(b.width)&&b.width>0?ptToDocxBorderSize(b.width)/8:0;
 const thickness=Math.max(...physical.map(c=>(border(c.style?.borders?.top)+border(c.style?.borders?.bottom))/2));
 return thickness<height?height-thickness:height;
}
