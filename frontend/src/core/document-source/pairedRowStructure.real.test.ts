import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts,clipEvenOdd,endPath,pushGraphicsState,popGraphicsState,rectangle} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {readNativePageStructure} from './nativePageStructure';
import {readNativeDocumentTables} from './nativeDocumentTables';
import {importOcrTable} from '../ocr/ocrTableImport';
import {tableRowsForCsv} from '../writer-v2/table-pro/tableCsv';
import type {OcrTableBlock} from '../ocr/types';
const rows=[['AB','ALPHA BETA'],['C/D','CENTRAL DRIVE'],['EF','ELECTRIC FEED'],['GH','GENERAL HEATING'],['IJ','INLET JUNCTION'],['KL','KEYED LATCH'],['MN','MAIN NETWORK'],['OP','OUTPUT PORT']];
async function source(clipped:boolean){
 const pdf=await PDFDocument.create(),page=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
 page.drawText('Glossary',{x:280,y:720,size:11,font});
 for(const [i,row] of rows.entries())for(const [j,text] of row.entries()){
  const y=690-i*17,x=(j===0?179:361)-font.widthOfTextAtSize(text,10)/2;
  if(clipped)page.pushOperators(pushGraphicsState(),rectangle(x,y+7,font.widthOfTextAtSize(text,10),.1),clipEvenOdd(),endPath());
  page.drawText(text,{x,y,size:10,font});
  if(clipped)page.pushOperators(popGraphicsState());
 }
 page.drawText('Report footer',{x:90,y:35,size:10,font});
 const bytes=await pdf.save();
 return getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
}
describe('shared paired rows on actual PDF bytes',()=>{
 it('native region query and OCR structure reuse one grid with eight original pairs',async()=>{
  const pdf=await source(false);
  try{
   const page=await pdf.getPage(1),signal=new AbortController().signal;
   const tables=await readNativeDocumentTables(page,{x:0,y:0,width:612,height:792},signal,pdf);
   const paired=tables.filter(t=>t.id.startsWith('paired-rows-'));
   expect(paired).toHaveLength(1);expect(paired[0].rows.map(r=>r.cells.map(c=>c.text))).toEqual(rows);
   const result=(await readNativePageStructure(page,pdf,signal))!;
   const table=result.blocks.find(b=>b.id===paired[0].id) as OcrTableBlock;
   expect(table).toBeDefined();expect(tableRowsForCsv(importOcrTable(table,{viewportTransform:result.viewportTransform}).data)).toEqual(rows);
   const ids=table.wordIds??[];expect(ids.length).toBe(16);
   expect(result.blocks.filter(b=>b.id!==table.id).flatMap(b=>b.wordIds??[]).some(id=>ids.includes(id))).toBe(false);
  }finally{await pdf.destroy();}
 });
 it('clipped source is never presented as confirmed native visibility',async()=>{
  const pdf=await source(true);
  try{
   const result=(await readNativePageStructure(await pdf.getPage(1),pdf,new AbortController().signal))!;
   expect(result.diagnostics?.some(d=>d.message.includes('clipping'))).toBe(true);
   for(const t of result.blocks.filter(b=>b.type==='table'))expect(t.verificationStatus).not.toBe('confirmed');
  }finally{await pdf.destroy();}
 });
});
