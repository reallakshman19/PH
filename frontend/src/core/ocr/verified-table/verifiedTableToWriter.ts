import { createVerifiedTableOutputGrid } from './verifiedTableOutputGrid';
import type { OcrAffineTransform } from '../types';
import type { OcrRegion } from '../ocrRegionModel';
import type { OcrTableBlock } from '../types';
import type { VerifiedTableCell, VerifiedTableDraft } from './verifiedTableTypes';
import { importOcrTable } from '../ocrTableImport';
import { createReviewedOcrTableWriterElement } from '../ocrWriterInsertion';

/** Preserve an available engine reading even when the existing recognizer
 * reports disagreement. This is a candidate, not a verified value.
 * Explicit user edits (including blank) are handled by the caller. */
export function availableTableReading(cell:VerifiedTableCell):string {
  return cell.text||cell.tesseractText||cell.alternatives?.find(v=>v.trim())||cell.paddleText||'';
}

/** Insertion uses the current candidate values, not the confirmed-only CSV.
 * An empty/unread value is still an editable cell. Pixel dimensions are
 * mapped proportionally into the selected source rectangle. */
export function verifiedTableToWriter(region:OcrRegion,draft:VerifiedTableDraft,value:(cell:VerifiedTableDraft['rows'][number][number])=>string,pixelToPdf?:OcrAffineTransform,outputGrid?:OcrTableBlock) {
  // Keep the detector's raster axes: a rotated PDF swaps its raw x/y extent.
  const sx=pixelToPdf?Math.hypot(pixelToPdf[0],pixelToPdf[1]):region.bbox.width/Math.max(1,draft.width);
  const sy=pixelToPdf?Math.hypot(pixelToPdf[2],pixelToPdf[3]):region.bbox.height/Math.max(1,draft.height);
  // The recognized row/column matrix is authoritative. OCR crops have insets
  // around the printed rules and may overlap vertically on curved scans.
  // Do not infer new columns from those content-crop edges.
  const grid=outputGrid??createVerifiedTableOutputGrid(draft);
  const naturalWidth=draft.width*sx;
  const naturalHeight=draft.height*sy;
  const values=new Map(draft.rows.flat().map(cell=>[cell.id,value(cell)]));
  const block:OcrTableBlock={...grid,id:region.id,rows:grid.rows.map(row=>({...row,cells:row.cells.map(cell=>({
    ...cell,text:values.get(cell.id)??'',
    bbox:{x:cell.bbox.x/grid.rect.width*naturalWidth,y:cell.bbox.y/grid.rect.height*naturalHeight,
      width:cell.bbox.width/grid.rect.width*naturalWidth,height:cell.bbox.height/grid.rect.height*naturalHeight},
  }))})),rect:{x:0,y:0,width:naturalWidth,height:naturalHeight}};
  const {data,warnings}=importOcrTable(block);
  return {element:createReviewedOcrTableWriterElement({documentFingerprint:region.documentFingerprint,region,tableData:data}),warnings};
}
