import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import type { CalloutTableData } from '@/core/callout/types';
import { fromWriterV2, preparePdfTable, renderPdfTable, pdfLibSink, wrapPdfLibFont, type LegacyWriterTable, type TextRun, type WrappedPdfLibFont } from '../../../packages/table-pro/src/index.js';
type PdfFont = import('pdf-lib').PDFFont;
export function workflowTableModel(data:CalloutTableData) {
  const style=data.style??{};
  const border={style:'single' as const,color:style.borderColor??'#d1d5db',width:style.borderWidth??1};
  const defaults={fontSize:style.fontSize??10,padding:style.cellPadding??4,borders:{top:border,right:border,bottom:border,left:border}};
  const columns=data.columns.length?data.columns:Array.from({length:Math.max(1,...data.rows.map(r=>r.cells.length))},(_,i)=>({id:'column-'+i}));
  const legacy:LegacyWriterTable={columns,hasHeaderRow:false,defaultCellStyle:defaults,rows:data.rows.map((row,r)=>({id:row.id,cells:row.cells.map(cell=>({
    id:cell.id,text:cell.text,rowSpan:cell.rowspan,colSpan:cell.colspan,style:{
      ...(r===0?{backgroundColor:style.headerBg??style.headerBackgroundColor??'#f1f5f9',bold:true}:{}),
      ...(cell.style?.backgroundColor?{backgroundColor:cell.style.backgroundColor}:{}),
      alignment:cell.style?.textAlign??cell.style?.align,
      ...(cell.style?.bold!==undefined||cell.style?.fontWeight!==undefined?{bold:cell.style?.bold??cell.style?.fontWeight==='bold'}:{}),
      italic:cell.style?.fontStyle==='italic',textColor:cell.style?.color,
    },
  }))}))};
  const result=fromWriterV2(legacy);
  if(result.table.rows[0])result.table.rows[0].role='header';
  return result;
}
/** Native vector table using legacy unrotated, top-origin macro coordinates. */
export async function drawWorkflowTable(bytes:Uint8Array,data:CalloutTableData,pages:number[],x:number,y:number,width:number,signal?:AbortSignal) {
  const lib=await pdfLib();
  const pdf=await lib.PDFDocument.load(bytes);
  const {table,warnings}=workflowTableModel(data);
  const fonts=new Map<string,WrappedPdfLibFont<PdfFont>>();
  const key=(run:TextRun)=>[!!run.bold,!!run.italic].join(':');
  for(const bold of [false,true])for(const italic of [false,true]){
    const font=bold?(italic?lib.StandardFonts.HelveticaBoldOblique:lib.StandardFonts.HelveticaBold):(italic?lib.StandardFonts.HelveticaOblique:lib.StandardFonts.Helvetica);
    fonts.set(key({text:'',bold,italic}),wrapPdfLibFont(await pdf.embedFont(font)));
  }
  const registry={resolve:(run:TextRun)=>fonts.get(key(run))!};
  const layout=preparePdfTable(table,width,registry);
  const diagnostics=[...warnings,...layout.warnings];
  let applied=0;
  for(const index of pages){
    throwIfAborted(signal,'native workflow table');
    const page=pdf.getPage(index);
    const availableW=page.getWidth()-x,availableH=page.getHeight()-y;
    if(availableW<=0||availableH<=0){diagnostics.push('Page '+(index+1)+': table anchor is outside the page.');continue;}
    const scale=Math.min(1,availableW/layout.widthPt,availableH/layout.heightPt);
    if(scale<1)diagnostics.push('Page '+(index+1)+': table fitted to available space ('+Math.round(scale*100)+'%).');
    renderPdfTable(layout.draw,{rect:{x,y:page.getHeight()-y-layout.heightPt*scale,width:layout.widthPt*scale,height:layout.heightPt*scale},basis:{x:0,y:0,width:page.getWidth(),height:page.getHeight(),rotation:0,userUnit:1},scale},registry,pdfLibSink<PdfFont,ReturnType<typeof lib.rgb>,ReturnType<typeof lib.degrees>>(page,lib));
    applied++;
  }
  throwIfAborted(signal,'save native workflow table');
  return {bytes:applied?await pdf.save():bytes,applied,warnings:diagnostics};
}
