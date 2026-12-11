import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from './nativePageStructure';
import {readNativeDocumentTables} from './nativeDocumentTables';
import {importOcrTable} from '../ocr/ocrTableImport';
import {tableRowsForCsv} from '../writer-v2/table-pro/tableCsv';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import {assignImageRegionOwners,imageOwnedTextForLayout} from '../ocr/layout/imageRegionOwnership';
import {reconcileNativeRegionPaint} from '../ocr/layout/nativeRegionVisibility';
import {inferRunningFurniture} from '../ocr/layout/runningFurniture';
import type {OcrPageResult,OcrDocumentResult,OcrAnyBlock} from '../ocr/types';

async function read(pdf:PDFDocument){
 const doc=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
 return doc;
}
const signal=()=>new AbortController().signal;
const documentResult=(pages:OcrPageResult[]):OcrDocumentResult=>({
 documentFingerprint:'layout-source-test',createdAt:'2026-12-10T00:00:00Z',engineId:'native-pdf',profileId:'default',pages,diagnostics:[]
});

describe('shared document layout upgrade: actual PDF and editable OOXML',()=>{
 it('CF-L03: native ruled grid retains signed values, real shading and physical cell borders',async()=>{
  const pdf=await PDFDocument.create(),p=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
  const matrix=[['TAG','LOAD','PRESSURE'],['V01','-12.50','0.001'],['V02','+23.25','150.0']];
  p.drawRectangle({x:60,y:660,width:300,height:25,color:rgb(.8,.9,1)});
  for(const x of [60,160,260,360])p.drawLine({start:{x,y:610},end:{x,y:685},thickness:.8,color:rgb(0,0,0)});
  for(const y of [610,635,660,685])p.drawLine({start:{x:60,y},end:{x:360,y},thickness:.8,color:rgb(0,0,0)});
  matrix.forEach((row,i)=>row.forEach((value,j)=>p.drawText(value,{x:70+j*100,y:668-i*25,size:10,font})));
  const doc=await read(pdf);
  try{
   const pg=await doc.getPage(1),tables=await readNativeDocumentTables(pg,{x:0,y:0,width:612,height:792},signal(),doc);
   expect(tables).toHaveLength(1);
   const source=(await readNativePageStructure(pg,doc,signal()))!;
   const writer=importOcrTable(tables[0],{viewportTransform:source.viewportTransform}).data;
   expect(tableRowsForCsv(writer)).toEqual(matrix);
   expect(tables[0].rows[0].cells.every(c=>!!c.sourceStyle?.backgroundColor)).toBe(true);
   expect(tables[0].rows[1].cells.some(c=>!!c.sourceStyle?.borders?.bottom)).toBe(true);
   const bytes=await exportOcrDocumentDocx(documentResult([source]),'real style',{preserveSourcePageGeometry:true});
   const zip=await JSZip.loadAsync(bytes.bytes);
   const xml=await zip.file('word/document.xml')!.async('string');
   expect(xml).toContain('-12.50');expect(xml).toContain('0.001');expect(xml).toContain('w:shd');
   expect(xml).toMatch(/<w:tblW[^>]*w:type="dxa"/);
  }finally{await doc.destroy();}
 });
 it('GF-L04: actual repeated PDF furniture becomes native Word header/footer; body remains editable',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  for(let i=0;i<3;i++){
   const p=pdf.addPage([612,792]);
   p.drawText('ENGINEERING REPORT',{x:60,y:758,size:11,font});
   p.drawText('Body revision '+(i+1),{x:42,y:670,size:12,font});
   p.drawText('Page '+(i+1)+' of 3',{x:490,y:30,size:10,font});
  }
  const doc=await read(pdf);
  try{
   const pages:OcrPageResult[]=[];
   for(let i=1;i<=3;i++)pages.push((await readNativePageStructure(await doc.getPage(i),doc,signal()))!);
   expect(inferRunningFurniture(pages).size).toBe(3);
   const before=JSON.stringify(pages);
   const result=await exportOcrDocumentDocx(documentResult(pages),'running furniture',{preserveSourcePageGeometry:true});
   expect(JSON.stringify(pages)).toBe(before);
   const zip=await JSZip.loadAsync(result.bytes);
   const body=await zip.file('word/document.xml')!.async('string');
   expect(body).not.toContain('ENGINEERING REPORT');
   for(let i=1;i<=3;i++)expect(body).toContain('Body revision '+i);
   const headerFiles=Object.keys(zip.files).filter(x=>/^word\/header\d+\.xml$/.test(x));
   const footerFiles=Object.keys(zip.files).filter(x=>/^word\/footer\d+\.xml$/.test(x));
   expect(headerFiles.length).toBeGreaterThan(0);expect(footerFiles.length).toBeGreaterThan(0);
   expect((await Promise.all(headerFiles.map(x=>zip.file(x)!.async('string')))).join('')).toContain('ENGINEERING REPORT');
   expect((await Promise.all(footerFiles.map(x=>zip.file(x)!.async('string')))).join('')).toContain('PAGE');
   expect(body).toMatch(/w:w="12240"/);
  }finally{await doc.destroy();}
 });
 it('CF-L02: region reconciliation preserves the visible owner and never restores omitted source text from stale lines',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
  p.drawText('VISIBLE ALPHA',{x:60,y:690,size:12,font});
  p.drawText('UNWITNESSED BETA',{x:60,y:620,size:12,font});
  const doc=await read(pdf);
  try{
   const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
   const target=page.words!.find(w=>w.text.includes('UNWITNESSED'))!;
   expect(target).toBeDefined();
   // Geometry-policy unit test: only this physical region receives negative
   // evidence. Actual rendered evidence is exercised in the browser test.
   const result=reconcileNativeRegionPaint(page,b=>b.y<650?'uniform':'nonuniform');
   expect(result.blocks.map(b=>b.text).join(' ')).toContain('VISIBLE ALPHA');
   expect(JSON.stringify(result)).not.toContain('UNWITNESSED BETA');
   expect(page.words!.some(w=>w.id===target.id)).toBe(true);
   expect(result.diagnostics?.some(d=>d.code==='OCR_NATIVE_RENDER_DISAGREEMENT')).toBe(true);
  }finally{await doc.destroy();}
 });
 it('GF-L02: image ownership is placement-specific, and crossing/overlapping evidence is not consumed',()=>{
  const blocks:OcrAnyBlock[]=[
   {id:'raster-in',type:'paragraph',rect:{x:10,y:10,width:20,height:10},text:'Image label'},
   {id:'raster-overlap',type:'paragraph',rect:{x:45,y:10,width:20,height:10},text:'Ambiguous label'},
   {id:'native',type:'paragraph',source:'native-pdf',rect:{x:10,y:30,width:20,height:10},text:'Native content'},
   {id:'crossing',type:'paragraph',rect:{x:95,y:10,width:30,height:10},text:'Crossing reading'}
  ];
  const regions=[{x:0,y:0,width:80,height:80},{x:40,y:0,width:60,height:80}];
  const owned=assignImageRegionOwners(blocks,regions);
  expect(owned.map(b=>b.sourceImageOrdinal)).toEqual([0,undefined,undefined,undefined]);
  const page:OcrPageResult={status:'success',pageNumber:1,pageType:'mixed',blocks:owned,sourceImageRegions:regions};
  expect([...imageOwnedTextForLayout(page,new Set([0]))]).toEqual(['raster-in']);
  expect([...imageOwnedTextForLayout(page,new Set([1]))]).toEqual([]);
  expect([...imageOwnedTextForLayout({...page,pageType:'scanned'},new Set([0]))]).toEqual([]);
  expect([...imageOwnedTextForLayout({...page,sourceImageRegions:undefined},new Set([0]))]).toEqual([]);
 });
});
