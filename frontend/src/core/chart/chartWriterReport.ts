import type { ChartDraft } from './manualChart';
import { chartWriterTable } from './chartExports';
import { createBlankWriterDocumentMeta,createWriterPageSetup,getWriterPageContentBounds } from '../writer-v2/writerDocumentMode';
import type { WriterElementV2 } from '../writer-v2/types';
/** Create an independent, editable report. Do not mutate the chart's source
 * PDF, copy its page identity or reserve space on unrelated existing pages. */
export function createChartWriterReport(draft:ChartDraft,wide=false){
 const portrait=createWriterPageSetup('A4');
 const columnCount=chartWriterTable(draft,portrait.width,wide).columns.length;
 const setup=columnCount>6?createWriterPageSetup('A4',{width:portrait.height,height:portrait.width}):portrait;
 const meta=createBlankWriterDocumentMeta({title:'Chart data',pageSetup:setup});
 const rect=getWriterPageContentBounds(meta.pageSetup);
 const tableData=chartWriterTable(draft,rect.width,wide);
 const element:WriterElementV2={
  id:'chart-table-'+meta.documentFingerprint,documentFingerprint:meta.documentFingerprint,
  pageIndex:0,type:'tableBox',rect,flowToPages:tableData.rows.length>0,tableData,
  plainText:[tableData.columns.map(c=>c.label).join('\t'),...tableData.rows.map(r=>r.cells.map(c=>c.text).join('\t'))].join('\n'),
  style:{zIndex:10,fontFamily:'Aptos',fontSize:10,textColor:'#111827',backgroundColor:'#FFFFFF',borderColor:'#CBD5E1',borderWidth:1,padding:0,opacity:1},
  createdAt:meta.createdAt,updatedAt:meta.updatedAt,locked:false,hidden:false,
 };
 return {meta,element};
}
export async function exportChartWriterReport(draft:ChartDraft,wide=false):Promise<Uint8Array>{
 const {meta,element}=createChartWriterReport(draft,wide);
 const {exportPdfHubWriterProject}=await import('../writer-v2/export/projectZip');
 return (await exportPdfHubWriterProject({documentFingerprint:meta.documentFingerprint,documentMeta:meta,elements:[element]})).bytes;
}
