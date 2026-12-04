import { applyVerifiedOutputDimensions } from './verifiedTableOutputGrid';
import type { OcrAffineTransform } from '../types';
import type { OcrRegion } from '../ocrRegionModel';
import type { OcrTableBlock } from '../types';
import type { VerifiedTableDraft } from './verifiedTableTypes';
import { importOcrTable } from '../ocrTableImport';
import { createReviewedOcrTableWriterElement } from '../ocrWriterInsertion';

/** Insertion uses the current candidate values, not the confirmed-only CSV.
 * An empty/unread value is still an editable cell. Pixel dimensions are
 * mapped proportionally into the selected source rectangle. */
export function verifiedTableToWriter(region:OcrRegion,draft:VerifiedTableDraft,value:(cell:VerifiedTableDraft['rows'][number][number])=>string,pixelToPdf?:OcrAffineTransform,outputGrid?:OcrTableBlock) {
  // Keep the detector's raster axes: a rotated PDF swaps its raw x/y extent.
  const sx=pixelToPdf?Math.hypot(pixelToPdf[0],pixelToPdf[1]):region.bbox.width/Math.max(1,draft.width);
  const sy=pixelToPdf?Math.hypot(pixelToPdf[2],pixelToPdf[3]):region.bbox.height/Math.max(1,draft.height);
  const block:OcrTableBlock={id:region.id,type:'table',rect:region.bbox,bbox:region.bbox,
    rows:draft.rows.map((row,r)=>({id:'row-'+r,cells:row.map(cell=>({
      id:cell.id,text:value(cell),confidence:cell.status==='candidate'?1:0,
      bbox:{x:cell.sourceRect.x*sx,y:cell.sourceRect.y*sy,width:cell.sourceRect.width*sx,height:cell.sourceRect.height*sy},
    }))}))};
  const {data,warnings}=importOcrTable(block);
  return {element:createReviewedOcrTableWriterElement({documentFingerprint:region.documentFingerprint,region,tableData:outputGrid?applyVerifiedOutputDimensions(data,outputGrid):data}),warnings};
}
