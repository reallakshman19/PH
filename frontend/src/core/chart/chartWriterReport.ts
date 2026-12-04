import type { ChartDraft } from './manualChart';
import { chartWriterTable } from './chartExports';
import { createBlankWriterDocumentMeta,createWriterPageSetup,getWriterPageContentBounds } from '../writer-v2/writerDocumentMode';
import type { WriterElementV2 } from '../writer-v2/types';
/** Create an independent, editable report. Do not mutate the chart's source
 * PDF, copy its page identity or reserve space on unrelated existing pages. */
export function createChartWriterReport(draft:ChartDraft,wide=false){
 const portrait=createWriterPageSetup('A4');
 const tableData=chartWriterTable(draft,getWriterPageContentBounds(portrait).width,wide);
 const columnCount=tableData.columns.length;
 const isNumber=(text:string)=>/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(text);
 const numericCells=tableData.rows.flatMap(row=>row.cells.filter(cell=>isNumber(cell.text)));
 const padding=tableData.defaultCellStyle?.padding??3;
 const fontSize=tableData.defaultCellStyle?.fontSize??10;
 // A round-trip numeric token is unbreakable in a Writer cell. Use the
 // exact Standard 14 Courier advance (0.6 em) to keep full digits on one line.
 const longest=numericCells.reduce((len,cell)=>Math.max(len,cell.text.length),0);
 const requiredWidth=longest*.6*fontSize+2*padding;
 const portraitWidth=getWriterPageContentBounds(portrait).width/columnCount;
 const setup=columnCount>6||requiredWidth>portraitWidth?createWriterPageSetup('A4',{width:portrait.height,height:portrait.width}):portrait;
 const meta=createBlankWriterDocumentMeta({title:'Chart data',pageSetup:setup});
 const rect=getWriterPageContentBounds(meta.pageSetup);
 const columnWidth=rect.width/columnCount;
 for(const column of tableData.columns) column.width=columnWidth;
 for(const cell of numericCells) {
  cell.style={fontFamily:'Courier New',fontSize:Math.min(fontSize,Math.max(1,(columnWidth-2*padding)/(.6*cell.text.length)))};
 }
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
