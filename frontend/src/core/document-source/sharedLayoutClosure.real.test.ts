import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from './nativePageStructure';
import {readNativeDocumentTables} from './nativeDocumentTables';
import {recoverPairedRowTables} from '../ocr/layout/pairedRowStructure';
import {imageFreeRuledBands} from '../ocr/tables/imageFreeRuledBands';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import type {OcrDocumentResult,OcrPageResult,OcrWord} from '../ocr/types';
import type {RuledComponent} from '../../../packages/table-pro/src/ruledComponents.js';
const signal=()=>new AbortController().signal;
const proxy=async(pdf:PDFDocument)=>getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
const result=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'source-layout-closure',createdAt:'2026-12-10T00:00:00Z',engineId:'tesseract-js',profileId:'default',pages,diagnostics:[]});

describe('source layout production reconciliation',()=>{
 it('CF01: actual PDF isolated separator lane retains all six legend relationships exactly once',async()=>{
  const pdf=await PDFDocument.create(),p=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
  const rows=[['A to B','First state'],['DX','Horizontal movement'],['DY','Vertical movement'],['DZ','Axial movement'],['HT','Test pressure'],['OP','Operating pressure']];
  rows.forEach(([key,value],i)=>{const y=640-i*14;p.drawText(key,{x:100,y,font,size:10});p.drawText(':',{x:185,y,font,size:10});p.drawText(value,{x:208,y,font,size:10});});
  const doc=await proxy(pdf);
  try{
   const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
   const table=page.blocks.find(b=>b.type==='table');
   expect(table?.type).toBe('table');if(table?.type!=='table')throw Error('No source table');
   expect(table.rows?.map(r=>r.cells.map(c=>c.text))).toEqual(rows.map(([k,v])=>[k+' :',v]));
   expect(table.wordIds).toHaveLength(18);expect(new Set(table.wordIds).size).toBe(18);
   expect(page.blocks.filter(b=>b!==table).flatMap(b=>b.wordIds??[]).some(id=>table.wordIds?.includes(id))).toBe(false);
  }finally{await doc.destroy();}
 });
 it('CF02: mixed physical form keeps complete ruled data bands outside real image placement',async()=>{
  const pdf=await PDFDocument.create(),p=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
  // Valid opaque 1x1 PNG, actually embedded/painted by PDF-lib.
  const logo=await pdf.embedPng(Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kv1sAAAAASUVORK5CYII=','base64')));
  p.drawImage(logo,{x:75,y:701,width:45,height:25});
  for(const y of [740,690,660,630,600,570,540])p.drawLine({start:{x:60,y},end:{x:360,y},thickness:.8,color:rgb(0,0,0)});
  for(const [x,top,bottom] of [[60,740,540],[360,740,540],[160,690,540],[260,600,540]])p.drawLine({start:{x,y:top},end:{x,y:bottom},thickness:.8,color:rgb(0,0,0)});
  const rows=[['ID','A001'],['CLASS','B200'],['STATUS','Active'],['REV','02','Approved'],['DATE','10 Dec','Final']];
  rows.forEach((row,i)=>row.forEach((text,j)=>p.drawText(text,{x:70+j*100,y:670-i*30,size:10,font})));
  const doc=await proxy(pdf);
  try{
   const page=await doc.getPage(1),images=[{x:75,y:701,width:45,height:25}];
   const tables=await readNativeDocumentTables(page,{x:0,y:0,width:612,height:792},signal(),doc,images);
   expect(tables).toHaveLength(1);
   expect(tables[0].rows.flatMap(r=>r.cells.map(c=>c.text)).filter(Boolean)).toEqual(rows.flat());
   expect(tables[0].rows.slice(0,3).some(r=>r.cells.some(c=>(c.colSpan??1)>1))).toBe(true);
   expect(tables[0].rect.y).toBeGreaterThan(100);
  }finally{await doc.destroy();}
 });
 it('CF03: source-layout table paragraphs use zero added spacing while auto-flow preserves existing layout',async()=>{
  const pdf=await PDFDocument.create(),p=pdf.addPage([612,792]),font=await pdf.embedFont(StandardFonts.Helvetica);
  p.drawText('Measured line one',{x:90,y:720,size:11,font});
  p.drawText('Measured line two',{x:90,y:705,size:11,font});
  for(const x of [90,190,290])p.drawLine({start:{x,y:640},end:{x,y:680},thickness:.5});
  for(const y of [640,660,680])p.drawLine({start:{x:90,y},end:{x:290,y},thickness:.5});
  for(let i=0;i<2;i++)for(let j=0;j<2;j++)p.drawText('Value '+(i*2+j+1),{x:95+j*100,y:666-i*20,size:10,font});
  const doc=await proxy(pdf);
  try{
   const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
   const normal=await exportOcrDocumentDocx(result([page])),layout=await exportOcrDocumentDocx(result([page]),undefined,{preserveSourcePageGeometry:true});
   const xml=async(bytes:Uint8Array)=>(await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
   const [a,b]=await Promise.all([xml(normal.bytes),xml(layout.bytes)]);
   const tables=b.match(/<w:tbl>.*?<\/w:tbl>/gs)??[];expect(tables).toHaveLength(1);
   expect(tables[0]).toMatch(/w:after="0"/);expect(tables[0]).toMatch(/w:type="dxa"/);
   for(let i=1;i<=4;i++){expect(a).toContain('Value '+i);expect(b).toContain('Value '+i);}
   expect(a).not.toMatch(/<w:tblW[^>]*w:type="dxa"/);
  }finally{await doc.destroy();}
 });
 it('GF01: moving delimiter columns and unrelated prose do not create a paired table',()=>{
  const word=(id:string,text:string,x:number,y:number,width:number):OcrWord=>({id,text,normalizedText:text,pageIndex:0,confidence:1,bbox:{x,y,width,height:10}});
  const words=Array.from({length:5},(_,i)=>[word('k'+i,'K'+i,20,20+i*15,15),word('s'+i,':',80+i*12,20+i*15,3),word('v'+i,'Separate reading '+i,220,20+i*15,100)]).flat();
  expect(recoverPairedRowTables({words,pageIndex:0,coordinateOrigin:'top-left'})).toEqual([]);
 });
 it('GF02: no invented separator when the image intersects a grid with no complete horizontal cut',()=>{
  const component:RuledComponent={region:{x:0,y:0,width:200,height:100},lines:[
   {x1:0,y1:0,x2:200,y2:0},{x1:0,y1:100,x2:200,y2:100},
   {x1:0,y1:0,x2:0,y2:100},{x1:100,y1:0,x2:100,y2:100},{x1:200,y1:0,x2:200,y2:100},
   {x1:0,y1:30,x2:90,y2:30},{x1:0,y1:60,x2:90,y2:60}
  ]};
  expect(imageFreeRuledBands([component],[{x:120,y:10,width:40,height:20}],.5)).toEqual([]);
  expect(imageFreeRuledBands([component],[{x:220,y:10,width:40,height:20}],.5)).toEqual([component]);
 });
});
