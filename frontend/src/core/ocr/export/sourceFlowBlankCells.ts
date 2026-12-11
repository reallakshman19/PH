import type {OcrPageResult,OcrTableCell} from '../types';
/** Blank ruled source cells have no witnessed ink inset. Do not let the
 * authored cell padding inflate a physical blank row in editable flow.
 * Preserve genuine empty cells as ordinary editable paragraphs, and never
 * infer blanks from suppressed, uncertain or unowned readings. */
export function projectSourceFlowBlankCells(page:OcrPageResult):OcrPageResult{
 if(page.geometryProvenance!=='pdf-user-space-v2'||!page.viewportTransform)return page;
 const references=new Set((page.nativeStoredReadingReferences??[]).map(ref=>ref.cellId));
 const counts=new Map<string,number>();
 for(const block of page.blocks)if(block.type==='table')for(const row of block.rows??[])for(const cell of row.cells)counts.set(cell.id,(counts.get(cell.id)??0)+1);
 const ruledBlank=(cell:OcrTableCell)=>{
  const b=cell.bbox,s=cell.sourceStyle;
  if(counts.get(cell.id)!==1||references.has(cell.id)||cell.text!==''||cell.confidence!==1||cell.sourceVisibility||cell.wordIds?.length||cell.sourceRunIds?.length||cell.runs?.length||!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0||cell.rowSpan&&cell.rowSpan>1||cell.colSpan&&cell.colSpan>1||s?.sourceInsets)return false;
  return [s?.borders?.top,s?.borders?.bottom].every(border=>border&&border.style!=='none'&&Number.isFinite(border.width)&&border.width!>0);
 };
 let changed=false;
 const blocks=page.blocks.map(block=>{
  if(block.type!=='table'||block.source!=='native-pdf'||!block.rows)return block;
  return {...block,rows:block.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   if(!ruledBlank(cell))return cell;
   changed=true;
   return {...cell,sourceStyle:{...cell.sourceStyle,padding:0,sourceInsets:{top:0,bottom:0,left:0,right:0}}};
  })}))};
 });
 return changed?{...page,blocks}:page;
}
