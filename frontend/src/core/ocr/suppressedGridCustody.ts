import type {OcrPageResult,OcrTableBlock,PdfRect} from './types';
import {cloneNativeStoredReadingReferences} from './nativeStoredReadingRefs';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';
import {sameFootprint} from './ocrMixedTableOwnership';

const exactRect=(a:PdfRect,b:PdfRect)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
/** A blank native table may be a genuine empty form. Only cells with
 * explicit suppression and unique original run custody establish this
 * alternative structural anchor. Blank form slots are never recovered. */
export function hasFullySuppressedGridCustody(page:OcrPageResult,native:OcrTableBlock,raster:OcrTableBlock):boolean{
 if(page.geometryProvenance!=='pdf-user-space-v2'||!sameFootprint(native.rect,raster.rect)||
  native.rows.length!==raster.rows.length||native.rows.length<2)return false;
 const index=resolveOcrSourcePageIndex(page,-1);
 if(index<0)return false;
 const refs=(cloneNativeStoredReadingReferences(page.nativeStoredReadingReferences)??[])
  .filter(ref=>ref.blockId===native.id&&(page.pageId?ref.sourcePageId===page.pageId:!ref.sourcePageId&&ref.sourcePageIndex===index));
 const byCell=new Map<string,typeof refs>();
 for(const ref of refs)if(ref.cellId){const items=byCell.get(ref.cellId)??[];items.push(ref);byCell.set(ref.cellId,items);}
 const seenCells=new Set<string>(),seenRuns=new Set<string>();
 let count=0;
 for(const [i,row] of native.rows.entries()){
  const other=raster.rows[i];if(row.cells.length!==other.cells.length)return false;
  for(const [j,cell] of row.cells.entries()){
   const observed=other.cells[j];
   if(seenCells.has(cell.id)||!sameFootprint(cell.bbox,observed.bbox)||(cell.rowSpan??1)!==(observed.rowSpan??1)||(cell.colSpan??1)!==(observed.colSpan??1))return false;
   seenCells.add(cell.id);
   if(cell.text.trim())return false;
   if(cell.sourceVisibility!=='suppressed'){if(observed.text.trim())return false;continue;}
   const owners=byCell.get(cell.id);
   if(owners?.length!==1)return false;
   const owner=owners[0],ids=new Set(owner.sourceRunIds),suppressed=new Set(owner.suppressedRunIds);
   if(!exactRect(owner.ownerRect,cell.bbox)||!ids.size||ids.size!==owner.sourceRunIds.length||suppressed.size!==ids.size||
    owner.runRects.length!==ids.size||new Set(owner.runRects.map(run=>run.runId)).size!==ids.size||
    [...ids].some(id=>!suppressed.has(id)||seenRuns.has(id)||!owner.runRects.some(run=>run.runId===id&&run.bbox.width>0&&run.bbox.height>0)))return false;
   ids.forEach(id=>seenRuns.add(id));count++;
  }
 }
 return count>=2;
}
