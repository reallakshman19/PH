import { describe,expect,it } from 'vitest';
import { PDFDocument,StandardFonts,rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { rasterizePdfPageForOcr,type PdfRasterizerDocumentLike } from '../ocr/pdfPageRasterizer';
import { readNativePageStructure } from './nativePageStructure';
import { readNativeDocumentTables } from './nativeDocumentTables';
import { importOcrTable } from '../ocr/ocrTableImport';
import { createReviewedOcrTableWriterElement } from '../ocr/ocrWriterInsertion';
import { createOcrRegion } from '../ocr/ocrRegionModel';
import { tableRowsForCsv,formatTableCsv } from '../writer-v2/table-pro/tableCsv';
import { tableDataToHtml,tableDataToTsv } from '../select-box-copy/tableReconstruction';
import { readExistingTextPageContentStreams } from '../../adapters/pdf-text/PdfLibExistingTextContentStreams';
import { readExistingTextScopedProgram } from '../existing-text/existingTextPageProgram';
import { nativeTableRuns } from './nativeTableRuns';
import { reconcileCrossCellGlyphs } from './nativeTableGlyphReconciliation';
import { exportWriterDocx } from '../writer-v2/export/writerDocxExporter';
import { partitionRuledComponents } from '../../../packages/table-pro/src/ruledComponents.js';

async function sourcePdf(){
 const pdf=await PDFDocument.create(),page=pdf.addPage([500,600]),font=await pdf.embedFont(StandardFonts.Helvetica);
 const expected=[[['Case','Value'],['A','-1722'],['B','001']],[['Pressure','Unit'],['-85.114','kPa'],['Blank','']]];
 for(const [i,rows] of expected.entries()){
  const y=390-i*280;
  for(const x of [70,220,370])page.drawRectangle({x:x-.2,y,width:.4,height:150,borderWidth:0,color:rgb(0,0,0)});
  for(const b of [0,50,100,150])page.drawRectangle({x:70,y:y+b-.2,width:300,height:.4,borderWidth:0,color:rgb(0,0,0)});
  for(const [r,row] of rows.entries())for(const [c,value] of row.entries())if(value)page.drawText(value,{x:82+c*150,y:y+120-r*50,size:12,font});
 }
 // Single-contact annotation mark near the top ruling, not another column.
 page.drawLine({start:{x:320,y:540},end:{x:320,y:560},color:rgb(1,0,0),thickness:1});
 page.drawText('OUTSIDE TABLE',{x:100,y:340,size:10,font});
 return {doc:await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise,expected};
}
const signal=()=>new AbortController().signal;
describe('shared disconnected native table query on real PDFs',()=>{
 it('returns two complete entities with stable cell identity independent of selection',async()=>{
  const {doc,expected}=await sourcePdf();
  try{
   const page=await doc.getPage(1),whole={x:0,y:0,width:500,height:600};
   const both=await readNativeDocumentTables(page,whole,signal());
   expect(both).toHaveLength(2);
   expect(both.map(t=>importOcrTable(t).data.rows.map(r=>r.cells.map(c=>c.text)))).toEqual(expected);
   const first=await readNativeDocumentTables(page,{x:65,y:385,width:310,height:160},signal());
   expect(first).toHaveLength(1);
   expect(first[0]).toBe(both[0]);
   expect(first[0].rows.map(r=>r.cells.map(c=>c.id))).toEqual(both[0].rows.map(r=>r.cells.map(c=>c.id)));
   expect(await readNativeDocumentTables(page,{x:100,y:400,width:200,height:100},signal())).toHaveLength(0);
   const ids=both.flatMap(t=>t.rows.flatMap(r=>r.cells.flatMap(c=>c.sourceRunIds??[])));
   expect(new Set(ids).size).toBe(ids.length);
  }finally{await doc.destroy();}
 });
 it('retains signed values, leading zeros, and blank cells through existing Writer CSV and DOCX',async()=>{
  const {doc,expected}=await sourcePdf();
  try{
   const page=await doc.getPage(1),tables=await readNativeDocumentTables(page,{x:0,y:0,width:500,height:600},signal());
   expect(tables).toHaveLength(2);
   for(const [i,t] of tables.entries()){
    const data=importOcrTable(t).data;
    expect(tableRowsForCsv(data)).toEqual(expected[i]);
    expect(formatTableCsv(tableRowsForCsv(data))).toBe(expected[i].map(row=>row.map(v=>'"'+v+'"').join(',')).join('\r\n')+'\r\n');
    expect(tableDataToTsv(data)).toBe(expected[i].map(row=>row.join('\t')).join('\n'));
    expect(tableDataToHtml(data)).toContain('<td>'+expected[i][1][1]+'</td>');
    const region=createOcrRegion({id:t.id,documentFingerprint:'real-pdf-test',pageIndex:0,bbox:{x:70,y:110,width:300,height:150},mode:'table',geometryProvenance:'pdf-user-space-v2'});
    const element=createReviewedOcrTableWriterElement({documentFingerprint:'real-pdf-test',region,tableData:data});
    const out=await exportWriterDocx({elements:[element]});
    expect(out.fatal).toBe(false);
    const xml=await (await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
    expect(xml.match(/<w:tr(?:\s|>)/g)).toHaveLength(expected[i].length);
    for(const value of expected[i].flat().filter(Boolean))expect(xml).toContain('>'+value+'</w:t>');
   }
  }finally{await doc.destroy();}
 });
 it('full-page document structure consumes shared tables once and retains outside prose',async()=>{
  const {doc,expected}=await sourcePdf();
  try{
   const page=await doc.getPage(1),structure=await readNativePageStructure(page,doc,signal());
   expect(structure).toBeDefined();
   const blocks=structure!.blocks;
   const tables=blocks.filter(b=>b.type==='table');
   expect(tables).toHaveLength(2);
   expect(tables.map(t=>importOcrTable(t as import('../ocr/types').OcrTableBlock,{viewportTransform:structure!.viewportTransform}).data.rows.map(r=>r.cells.map(c=>c.text)))).toEqual(expected);
   expect(blocks.filter(b=>b.type!=='table').map(b=>b.text).join(' ')).toContain('OUTSIDE TABLE');
   const ids=blocks.flatMap(b=>b.wordIds??[]);
   expect(new Set(ids).size).toBe(ids.length);
   expect(new Set(structure!.words?.map(w=>w.id)).size).toBe(ids.length);
  }finally{await doc.destroy();}
 });
 it('preserves a real merged engineering header and source-raised unit through native full-page Writer exports',async()=>{
  const source=await PDFDocument.create(),sheet=source.addPage([420,280]),font=await source.embedFont(StandardFonts.Helvetica);
  // Three logical columns, two header rows. First heading spans two rows;
  // GLOBAL AXIS spans two columns. No line through either physical master.
  for(const x of [50,150,350])sheet.drawLine({start:{x,y:80},end:{x,y:200},thickness:.5});
  sheet.drawLine({start:{x:250,y:80},end:{x:250,y:160},thickness:.5});
  for(const y of [80,120,200])sheet.drawLine({start:{x:50,y},end:{x:350,y},thickness:.5});
  sheet.drawLine({start:{x:150,y:160},end:{x:350,y:160},thickness:.5});
  for(const [text,x,y] of [['NODE',60,171],['GLOBAL AXIS',160,176],['VALUE',160,136],['UNIT',260,136],['001',60,96],['-1722',160,96],['kg/cm',260,96]] as const)
   sheet.drawText(text,{x,y,font,size:12});
  sheet.drawText('3',{x:260+font.widthOfTextAtSize('kg/cm',12),y:100.2,font,size:7.5});
  const doc=await getDocument({data:(await source.save()).slice(),useSystemFonts:true}).promise;
  try{
   const raster=await rasterizePdfPageForOcr({document:doc as unknown as PdfRasterizerDocumentLike,pageIndex:0,skipNativePageRaster:true,signal:signal()});
   expect(raster.imageBytes).toHaveLength(0);
   const native=raster.nativePageResult!;
   const tables=native.blocks.filter(b=>b.type==='table') as import('../ocr/types').OcrTableBlock[];
   expect(tables).toHaveLength(1);
   const data=importOcrTable(tables[0],{viewportTransform:native.viewportTransform}).data;
   expect(data.rows[0].cells[0].rowSpan).toBe(2);
   expect(data.rows[0].cells[1].colSpan).toBe(2);
   expect(data.rows[2].cells[2].runs?.some(r=>r.text==='3'&&r.script==='super')).toBe(true);
   expect(tableRowsForCsv(data)).toEqual([['NODE','GLOBAL AXIS',''],['','VALUE','UNIT'],['001','-1722','kg/cm³']]);
   const html=tableDataToHtml(data);
   expect(html).toContain('rowspan="2"');expect(html).toContain('colspan="2"');expect(html).toContain('<sup>3</sup>');
   const region=createOcrRegion({id:tables[0].id,documentFingerprint:'rich-native-test',pageIndex:0,bbox:tables[0].rect,mode:'table',geometryProvenance:'pdf-user-space-v2'});
   const result=await exportWriterDocx({elements:[createReviewedOcrTableWriterElement({documentFingerprint:'rich-native-test',region,tableData:data})]});
   expect(result.fatal).toBe(false);
   const xml=await (await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');
   expect(xml).toContain('w:val="superscript"');expect(xml).toContain('w:gridSpan');expect(xml).toContain('w:vMerge');
   expect(xml).toContain('>-1722</w:t>');expect(xml).toContain('>001</w:t>');
  }finally{await doc.destroy();}
 });
 it('uses the real source editor glyph advances to reconcile a long native show',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([500,400]),font=await pdf.embedFont(StandardFonts.Helvetica);
  const text='1                 Design Data';
  page.drawText(text,{x:80,y:200,size:12,font});
  const bytes=await pdf.save();
  const source=await readExistingTextPageContentStreams(bytes,0);
  const program=readExistingTextScopedProgram(source,undefined,true);
  const show=program?.shows.find(s=>s.text===text);
  expect(show?.glyphs?.length).toBe(text.length);
  expect(show?.placement?.advancePt).toBeCloseTo(font.widthOfTextAtSize(text,12),2);
  const run=nativeTableRuns([{str:text,transform:show!.renderMatrix,width:show!.placement!.advancePt!}],0)[0];
  const result=reconcileCrossCellGlyphs([run],new Set([run.id]),show!.glyphs!);
  expect(result.unresolved).toEqual([]);
  expect(result.runs.map(r=>r.text).join('')).toBe(text.replace(/\s+/g,''));
  expect(result.runs.every(r=>r.parentRunId===run.id)).toBe(true);
  const missing=reconcileCrossCellGlyphs([run],new Set([run.id]),show!.glyphs!.slice(1));
  expect(missing.unresolved).toEqual([run.id]);
  expect(missing.runs[0]).toBe(run);
 });
 it('does not treat separate non-grid marks as a table',()=>{
  const lines=[{x1:0,y1:0,x2:100,y2:0},{x1:0,y1:20,x2:100,y2:20},{x1:120,y1:0,x2:120,y2:40}];
  expect(partitionRuledComponents(lines,.5)).toEqual([]);
 });
});
