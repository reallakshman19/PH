import type { OcrDocumentResult } from '../types';
import { convertOcrDocumentToWriterElements } from '../ocrDocumentToWriterV2';
import { buildPhysicalExportEntries,formatCoverageMarker } from './ocrMarkdownProjection';
import { exportWriterDocx } from '../../writer-v2/export/writerDocxExporter';

/** Projection only: existing document structure -> existing Writer -> DOCX.
 * Selected source pages are kept in physical order including blank pages.
 * Incomplete pages retain an explicit advisory note, not a fabricated reading. */
export async function exportOcrDocumentDocx(result:OcrDocumentResult,title?:string){
 const entries=buildPhysicalExportEntries(result);
 const ordinal=new Map(entries.map((entry,index)=>[entry.sourcePageIndex,index]));
 const conversion=convertOcrDocumentToWriterElements(result);
 const elements=conversion.elements.flatMap(element=>{
  const pageIndex=ordinal.get(element.pageIndex);
  return pageIndex===undefined?[]:[{...element,pageIndex}];
 });
 const warnings=[...(conversion.warnings??[])];
 for(const [index,entry] of entries.entries()){
  const marker=formatCoverageMarker(entry);
  if(!marker||entry.outcome?.status==='blank'||entry.page?.isBlankPage)continue;
  warnings.push(marker.replace(/^> /,''));
  // Preserve source coverage warning in the actual document, even if the
  // incomplete page has some editable content.
  const timestamp=result.createdAt;
  elements.push({id:'source-coverage-'+entry.sourcePageIndex,documentFingerprint:result.documentFingerprint,pageIndex:index,
   type:'richTextBox',rect:{x:0,y:0,width:1,height:1},plainText:marker.replace(/^> /,''),style:{zIndex:0},createdAt:timestamp,updatedAt:timestamp,locked:false,hidden:false});
 }
 const output=await exportWriterDocx({elements,title,sourcePageCount:entries.length||1});
 return {...output,sourcePageCount:entries.length,warnings};
}
