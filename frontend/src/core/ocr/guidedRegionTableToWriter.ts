import type { GuidedRegionOcrResult } from './guidedRegionOcr';
import type { VerifiedTableCell } from './verified-table/verifiedTableTypes';
import type { OcrRegion } from './ocrRegionModel';
import { verifiedTableToWriter, availableTableReading } from './verified-table/verifiedTableToWriter';
import { recoverOcrTableForInsertion } from './ocrTableFallback';
import { invertAffineMatrix } from '../cad-geometry/matrix';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import { importOcrTable } from './ocrTableImport';
import { createReviewedOcrTableWriterElement } from './ocrWriterInsertion';

/** Adapt the completed OCR preview. No OCR, PDF decoding, model loading or
 * raster processing happens during insertion. Native readings fill unread
 * cells; differing nonempty readings remain candidates, not inferred truth. */
export function guidedRegionTableToWriter(region:OcrRegion,result:Extract<GuidedRegionOcrResult,{kind:'table'}>){
  if(result.table){
    const conflicts=result.table.rows.flat().filter(cell=>{
      const native=result.nativeByCell.get(cell.id);
      return native?.trim()&&cell.text.trim()&&native.trim()!==cell.text.trim();
    }).length;
    const reading = (cell: VerifiedTableCell) =>
      cell.text.trim() ? cell.text : result.nativeByCell.get(cell.id) ?? availableTableReading(cell);
    const converted=verifiedTableToWriter(region,result.table,reading,result.pixelToPdf);
    const unresolvedIds = new Set(result.table.rows.flat()
      .filter(cell => cell.status !== 'blank' && !reading(cell).trim()).map(cell => cell.id));
    if(conflicts)converted.warnings.push(`${conflicts} native/OCR differences; existing OCR candidates retained. Compare with the source if needed.`);
    converted.warnings.push(...(result.warnings??[]));
    return { ...converted, unresolvedIds };
  }
  const fallback=result.nativeTable?{block:result.nativeTable,warnings:['Existing native PDF vector geometry reused.',...(result.nativeTable.readingWarnings??[])]}:result.recoveredTable?
    {block:result.recoveredTable,warnings:['Straight printed grid with region OCR readings. Compare uncertain values with the source.']}:recoverOcrTableForInsertion({id:region.id,pageIndex:region.pageIndex,rect:region.bbox,
    words:result.fallbackWords??result.nativeWords,text:result.fallbackText,viewportTransform:result.viewportTransform});
  const imported=importOcrTable(fallback.block);
  const native=result.nativeTableDirect&&result.nativeTable&&result.viewportTransform;
  const inverse=native?invertAffineMatrix([...native]):null;
  const basis=inverse&&result.nativeTable?{...region,id:region.id+':'+result.nativeTable.id,bbox:projectRectWithAffineTransform(result.nativeTable.bbox??result.nativeTable.rect,inverse)}:region;
  return {element:createReviewedOcrTableWriterElement({documentFingerprint:region.documentFingerprint,region:basis,tableData:imported.data}),
    warnings:[...(result.warnings??[]),...fallback.warnings,...imported.warnings]};
}
