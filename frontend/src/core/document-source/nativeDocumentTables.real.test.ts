import { describe,expect,it } from 'vitest';
import { buildReviewedMtoTables,reviewMtoRows,suggestedMtoColumns,checkedMtoGeometry,editableMtoFields,suggestedEditableMtoColumns,exportMtoCsv } from '../engineering-workspace/regionMto';
import type { EngineeringObject } from '../engineering-workspace/projectCodec';
import type { GuidedRegionOcrResult } from '../ocr/guidedRegionOcr';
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
import { reconcileCrossCellGlyphs,measureNativeMixedGlyphSizes,applyMeasuredNativeTableTypography } from './nativeTableGlyphReconciliation';
import { exportWriterDocx } from '../writer-v2/export/writerDocxExporter';
import { exportOcrDocumentDocx } from '../ocr/export/exportOcrDocumentDocx';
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
 it('publishes both real native tables through the direct OCR DOCX route with exact ordered cells',async()=>{
  const {doc,expected}=await sourcePdf();
  try{
   const structure=await readNativePageStructure(await doc.getPage(1),doc,signal());
   expect(structure).toBeDefined();
   const before=JSON.stringify(structure);
   const result=await exportOcrDocumentDocx({
    documentFingerprint:'native-source-direct-docx',createdAt:'2026-01-01T00:00:00Z',
    engineId:'tesseract-js',profileId:'default',pages:[structure!],diagnostics:[],
   },'Direct native engineering tables');
   expect(result.fatal).toBe(false);
   expect(result.sourcePageCount).toBe(1);
   const xml=await (await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');
   const dom=new DOMParser().parseFromString(xml,'application/xml');
   const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
   const direct=(parent:Element,name:string)=>Array.from(parent.children).filter(el=>el.namespaceURI===ns&&el.localName===name);
   const body=dom.getElementsByTagNameNS(ns,'body')[0];
   expect(body).toBeDefined();
   const tableCells=direct(body,'tbl').map(t=>direct(t,'tr').map(r=>direct(r,'tc').map(c=>
    Array.from(c.getElementsByTagNameNS(ns,'t')).map(n=>n.textContent??'').join(''))));
   // The independent authored matrix detects swapped or misplaced values,
   // duplicated tables and missing blanks, not merely presence of tokens.
   expect(tableCells).toEqual(expected);
   const prose=direct(body,'p').flatMap(p=>Array.from(p.getElementsByTagNameNS(ns,'t')).map(n=>n.textContent??'')).join(' ');
   expect(prose.match(/OUTSIDE TABLE/g)).toHaveLength(1);
   expect(JSON.stringify(structure)).toBe(before);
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
 it('projects a real native material PDF into both MTO modes without inventing tags or losing quantity precision',async()=>{
  const pdf=await PDFDocument.create(),sheet=pdf.addPage([500,400]),font=await pdf.embedFont(StandardFonts.Helvetica);
  const values=[['Tag','Description','Qty','Unit'],['L-01','Pipe','6.50','m'],['L-02','Bend','-2.50','ea'],['L-99','Spare','1','ea']];
  const edges=[40,140,270,360,460],bottom=100,top=300;
  for(const x of edges)sheet.drawLine({start:{x,y:bottom},end:{x,y:top},thickness:.5});
  for(let y=bottom;y<=top;y+=50)sheet.drawLine({start:{x:40,y},end:{x:460,y},thickness:.5});
  values.forEach((row,r)=>row.forEach((value,c)=>sheet.drawText(value,{x:edges[c]+8,y:top-r*50-30,font,size:12})));
  const doc=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
  try{
   const tables=await readNativeDocumentTables(await doc.getPage(1),{x:0,y:0,width:500,height:400},signal(),doc);
   expect(tables).toHaveLength(1);
   const result:Extract<GuidedRegionOcrResult,{kind:'table'}>={kind:'table',table:null,nativeTable:tables[0],nativeTables:tables,nativeTableDirect:true,
     nativeByCell:new Map(),nativeWords:[],sourceImage:new Uint8Array(),width:500,height:400};
   const objects:EngineeringObject[]=[{id:'one',origin:'vector',type:'line',pageNumber:1,rect:{x:1,y:1,width:10,height:0},createdAt:1,updatedAt:1,
    data:{isPipeRun:true,branchName:'L-01',points:[1,1,11,1],coordinateSpace:'page'}}];
   for(const independent of [false,true]){
    const [{grid}]=buildReviewedMtoTables(result,independent);
    expect(grid.columns).toEqual(values[0]);
    const rows=reviewMtoRows(grid,suggestedMtoColumns(grid.columns),objects,1);
    expect(rows.map(row=>[row.tag,row.quantity,row.link?.id])).toEqual([['L-01','6.50','one'],['L-02','-2.50',undefined],['L-99','1',undefined]]);
    expect(checkedMtoGeometry(rows,[2])).toEqual({ids:['one'],view:'piping'});
    expect(checkedMtoGeometry(rows,[2,3])).toBeNull();
    const fields=editableMtoFields(grid,3,suggestedEditableMtoColumns(grid.columns));
    expect(exportMtoCsv([fields])).toContain('"-2.50"');
   }
   const draft={...tables[0],verificationStatus:'draft' as const};
   const [{grid}]=buildReviewedMtoTables({...result,nativeTable:draft,nativeTables:[draft]},true);
   const rows=reviewMtoRows(grid,suggestedMtoColumns(grid.columns),objects,1);
   expect(rows[0].tagEvidence).toBe('OCR candidate');
   expect(checkedMtoGeometry(rows,[2])).toBeNull();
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

it('uses real decoded mixed-size glyphs without changing source literals or cell identity',async()=>{
 const pdf=await PDFDocument.create(),sheet=pdf.addPage([500,400]),font=await pdf.embedFont(StandardFonts.Helvetica);
 // Two actual text shows at the same baseline; independent physical sizes.
 const a='Engineering ',b='reading',x=100,y=200;
 sheet.drawText(a,{font,x,y,size:14});sheet.drawText(b,{font,x:x+font.widthOfTextAtSize(a,14),y,size:10});
 const bytes=await pdf.save(),program=readExistingTextScopedProgram(await readExistingTextPageContentStreams(bytes,0),undefined,true);
 const glyphs=program!.shows.flatMap(s=>s.glyphs??[]);
 const width=font.widthOfTextAtSize(a,14)+font.widthOfTextAtSize(b,10);
 const [run]=nativeTableRuns([{str:a+b,transform:[14,0,0,14,x,y],width}],0);
 const measured=measureNativeMixedGlyphSizes([run],glyphs,1);
 expect(measured).toHaveLength(1);expect(measured[0].text).toBe(a+b);
 expect(measured[0].sizes[0]).toBeCloseTo(14*4/3,6);expect(measured[0].sizes.at(-1)).toBeCloseTo(10*4/3,6);
 expect(measureNativeMixedGlyphSizes([run],glyphs.slice(1),1)).toEqual([]);
 expect(measureNativeMixedGlyphSizes([run],[...glyphs,...glyphs],1)).toEqual([]);
 expect(measureNativeMixedGlyphSizes([{...run,text:'different literal'}],glyphs,1)).toEqual([]);
 expect(measureNativeMixedGlyphSizes([run],glyphs,2)[0].sizes[0]).toBeCloseTo(28*4/3,6);
 const table:import('../ocr/types').OcrTableBlock={id:'t',type:'table',source:'native-pdf',pageIndex:0,rect:{x:80,y:170,width:300,height:50},text:a+b,rows:[{id:'r',cells:[{id:'c',text:a+b,confidence:1,bbox:{x:80,y:170,width:300,height:50},sourceRunIds:[run.id],runs:[{text:a+b}],sourceStyle:{alignment:'left'}}]}]};
 const before=JSON.stringify(table),result=applyMeasuredNativeTableTypography([table],[run],measured,[1,0,0,-1,0,400])[0];
 const cell=result.rows[0].cells[0];
 expect(cell.runs!.map(r=>r.text).join('')).toBe(a+b);expect(cell.runs!.map(r=>r.size)).toEqual([14*4/3,10*4/3]);
 expect(cell.sourceRunIds).toEqual([run.id]);expect(cell.id).toBe('c');expect(JSON.stringify(table)).toBe(before);
 expect(applyMeasuredNativeTableTypography([table,table],[run],measured,[1,0,0,-1,0,400])[0]).toBe(table);
 expect(applyMeasuredNativeTableTypography([table],[run],[],[1,0,0,-1,0,400])[0]).toBe(table);
});
