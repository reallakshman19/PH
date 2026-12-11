import {describe,it,expect} from 'vitest';
import {PDFDocument,PDFName,PDFNumber,StandardFonts,rgb} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from './nativePageStructure';
import {readNativeDocumentTables} from './nativeDocumentTables';
import {inferRunningFurniture} from '../ocr/layout/runningFurniture';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import {measureSourceBlockGeometry} from '../ocr/layout/sourceBlockGeometry';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import {createOcrProjectPayload,readOcrProjectPayloadFromZip,writeOcrProjectPayloadToZip} from '../ocr/ocrProjectCodec';
import {transformOcrPageResult} from '../ocr/ocrPageAnchor';
import {sourceDocxPageSetup} from '../ocr/export/ocrDocxPageSetup';
import type {OcrDocumentResult,OcrPageResult} from '../ocr/types';
const signal=()=>new AbortController().signal;
const proxy=async(pdf:PDFDocument)=>getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
const result=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'physical-lanes-real',createdAt:'2026-12-10T00:00:00Z',engineId:'tesseract-js',profileId:'balanced',pages,diagnostics:[]});
describe('physical source ownership and editable Word geometry',()=>{
 it('CF1: real landscape PDF recovers separate slash page-number lane and unique cover footer without consuming unrelated content',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  for(let i=0;i<4;i++){
   const p=pdf.addPage([842,595]);
   p.drawText('Editable heading '+i,{x:80,y:500,size:14,font});
   p.drawText('Source body '+i,{x:80,y:180,size:11,font});
   p.drawText(i===0?'Cover revision control':'Repeated revision control',{x:60,y:25,size:9,font});
   if(i>0)p.drawText((i+1)+' / 4',{x:760,y:25,size:9,font});
  }
  const doc=await proxy(pdf);
  try{
   const pages:OcrPageResult[]=[];for(let i=1;i<=4;i++)pages.push((await readNativePageStructure(await doc.getPage(i),doc,signal()))!);
   const before=JSON.stringify(pages),f=inferRunningFurniture(pages);
   expect(f.get(pages[0])?.setup.runningFooter).toBe('Cover revision control');
   expect(f.get(pages[1])?.setup.sourceDocxFooter?.numberFormat).toBe('slash');
   expect(f.get(pages[1])?.setup.footerPageNumbers).toBe(true);
   expect(inferRunningFurniture(pages.slice(1)).get(pages[1])?.setup.footerPageNumbers).toBeUndefined();
   const out=await exportOcrDocumentDocx(result(pages),'Physical footer',{preserveSourcePageGeometry:true});
   const zip=await JSZip.loadAsync(out.bytes),xml=await zip.file('word/document.xml')!.async('string');
   const footer=(await Promise.all(Object.keys(zip.files).filter(n=>/^word\/footer\d+\.xml$/.test(n)).map(n=>zip.file(n)!.async('string')))).join('');
   expect(xml).not.toContain('Cover revision control');expect(footer).toContain('Cover revision control');
   expect(footer).toContain('PAGE');expect(footer).toContain(' / ');expect(footer).toMatch(/w:val="right"/);
   for(let i=0;i<4;i++)expect(xml).toContain('Source body '+i);
   expect(JSON.stringify(pages)).toBe(before);
  }finally{await doc.destroy();}
 });
 it('CF2: explicit measured note marker and continuation remain one source owner, with native Word tab/hanging indent',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
  p.drawText('*',{x:60,y:650,size:10,font});
  p.drawText('A measured source note',{x:92,y:650,size:10,font});
  p.drawText('continues on its next line.',{x:92,y:636,size:10,font});
  p.drawText('Independent left paragraph',{x:60,y:520,size:10,font});
  p.drawText('Independent right paragraph',{x:320,y:520,size:10,font});
  const doc=await proxy(pdf);
  try{
   const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
   const note=page.blocks.find(b=>b.text?.includes('measured source note'))!;
   expect(note.text).toBe('*\tA measured source note\ncontinues on its next line.');
   expect(note.wordIds).toHaveLength(3);expect(new Set(page.blocks.flatMap(b=>b.wordIds??[])).size).toBe(page.words?.length);
   const rect=projectRectWithAffineTransform(note.rect,page.viewportTransform!);
   expect(measureSourceBlockGeometry(page,note,rect).hangingBodyX).toBeCloseTo(92,1);
   expect(page.blocks.some(b=>b.text?.includes('Independent left')&&b.text?.includes('Independent right'))).toBe(false);
   const out=await exportOcrDocumentDocx(result([page]),'Note',{preserveSourcePageGeometry:true});
   const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   expect(xml).toContain('<w:tab/>');expect(xml).toContain('w:hanging="640"');
   expect(xml).toContain('continues on its next line.');
  }finally{await doc.destroy();}
 });
 it('CF3: physically painted tall form cell retains lower label and thin filled rule color',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
  const color=rgb(.2,.3,.4);
  for(const y of [550,650,680])p.drawRectangle({x:60,y:y-.25,width:300,height:.5,color});
  for(const x of [60,160,360])p.drawRectangle({x:x-.25,y:550,width:.5,height:130,color});
  p.drawText('Field',{x:70,y:660,size:10,font});p.drawText('Value',{x:170,y:660,size:10,font});
  p.drawText('Bottom label',{x:70,y:554,size:10,font});p.drawText('Upper label',{x:170,y:635,size:10,font});
  const doc=await proxy(pdf);
  try{
   const table=(await readNativeDocumentTables(await doc.getPage(1),{x:0,y:0,width:612,height:792},signal(),doc))[0];
   expect(table).toBeDefined();
   const cells=table.rows.flatMap(r=>r.cells);
   expect(cells.find(c=>c.text==='Bottom label')?.sourceStyle?.verticalAlign).toBe('bottom');
   expect(cells.find(c=>c.text==='Upper label')?.sourceStyle?.verticalAlign).toBe('top');
   expect(cells.find(c=>c.text==='Bottom label')?.sourceStyle?.borders?.bottom?.color).toMatch(/^#[0-9a-f]{6}$/i);
  }finally{await doc.destroy();}
 });
});

it('retains actual PDF.js line baselines through existing OCR ZIP and PageGraph projection',async()=>{
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
 p.drawText('Measured first text',{x:60,y:650,size:11,font});
 p.drawText('Measured second text',{x:60,y:636,size:10,font});
 const doc=await proxy(pdf);
 try{
  const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
  const block=page.blocks.find(b=>b.text?.includes('Measured first text')&&b.text?.includes('Measured second text'))!;
  expect(block).toBeDefined();
  const lines=page.lines!.filter(l=>block.lineIds?.includes(l.id));
  expect(lines).toHaveLength(2);
  expect(lines.map(l=>l.nativeBaseline?.origin[1])).toEqual([650,636]);
  const before=JSON.stringify(page);
  const input=result([page]);
  const payload=createOcrProjectPayload({documentFingerprint:input.documentFingerprint,result:input});
  const zip=new JSZip();await writeOcrProjectPayloadToZip(zip,payload);
  const reopened=await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'})));
  const saved=reopened!.result!.pages[0],savedBlock=saved.blocks.find(b=>b.id===block.id)!;
  expect(saved.lines!.map(l=>l.nativeBaseline)).toEqual(page.lines!.map(l=>l.nativeBaseline));
  expect(payload.result!.pages[0].lines![0].nativeBaseline).not.toBe(page.lines![0].nativeBaseline);
  expect(payload.result!.pages[0].lines![0].nativeBaseline!.origin).not.toBe(page.lines![0].nativeBaseline!.origin);
  expect(measureSourceBlockGeometry(saved,savedBlock,projectRectWithAffineTransform(savedBlock.rect,saved.viewportTransform!)).linePitch).toBeCloseTo(14,4);
  const rotated=transformOcrPageResult(saved,saved.pageId,0,90,612,792);
  expect(rotated.lines!.map(l=>l.nativeBaseline)).toEqual(saved.lines!.map(l=>l.nativeBaseline));
  expect(rotated.lines![0].nativeBaseline!.origin).not.toBe(saved.lines![0].nativeBaseline!.origin);
  expect(JSON.stringify(page)).toBe(before);
 }finally{await doc.destroy();}
});

it('keeps measured viewport dimensions consistent with a real rotated and cropped PDF',async()=>{
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
 p.drawText('Physical source',{x:100,y:650,size:12,font});
 const doc=await proxy(pdf);
 try{
  const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
  const word=page.words![0],before=JSON.stringify(page);
  const rotated=transformOcrPageResult(page,page.pageId,0,90,612,792);
  expect(rotated.viewportTransform).toEqual([0,1,1,0,0,0]);
  expect([rotated.width,rotated.height]).toEqual([792,612]);
  expect(rotated.words![0].bbox).toEqual(word.bbox);
  expect(sourceDocxPageSetup(rotated)).toMatchObject({width:792,height:612});
  const restored=transformOcrPageResult(rotated,rotated.pageId,0,270,792,612);
  expect(restored.viewportTransform).toEqual(page.viewportTransform);
  expect([restored.width,restored.height]).toEqual([612,792]);
  const crop={pageIndex:0,previous:{x:0,y:0,width:612,height:792},next:{x:20,y:30,width:570,height:730},shift:{x:-20,y:-32},userUnit:1,rotation:0 as const,displayWidth:570,displayHeight:730};
  const cropped=transformOcrPageResult(page,page.pageId,0,0,0,0,crop);
  expect(cropped.viewportTransform).toEqual([1,0,0,-1,-20,760]);
  expect(sourceDocxPageSetup(cropped)).toMatchObject({width:570,height:730});
  expect(cropped.words![0].bbox).toEqual(word.bbox);
  expect(JSON.stringify(page)).toBe(before);
 }finally{await doc.destroy();}
});

it('uses physical point font sizes consistently for prose and table cells on scaled PDF user space',async()=>{
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([306,396]);
 p.node.set(PDFName.of('UserUnit'),PDFNumber.of(2));
 p.drawText('Measured body',{x:30,y:330,size:10,font});
 for(const y of [220,240,260])p.drawLine({start:{x:30,y},end:{x:240,y},thickness:.5});
 for(const x of [30,120,240])p.drawLine({start:{x,y:220},end:{x,y:260},thickness:.5});
 for(const [x,y,text] of [[40,246,'Item'],[130,246,'Value'],[40,226,'Pipe'],[130,226,'12.5']] as const)p.drawText(text,{x,y,size:9,font});
 const doc=await proxy(pdf);
 try{
  const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
  expect([page.width,page.height]).toEqual([612,792]);
  const body=page.blocks.find(b=>b.text==='Measured body')!;
  expect(body.nativeFontSizePt).toBeCloseTo(20,4);
  expect(body.nativeTextRuns?.[0].fontSizePt).toBeCloseTo(20,4);
  const table=page.blocks.find(b=>b.type==='table')!;
  expect(table.rows!.flatMap(r=>r.cells).find(c=>c.text==='12.5')?.sourceStyle?.fontSize).toBeCloseTo(18,4);
  const out=await exportOcrDocumentDocx(result([page]),'Scaled source',{preserveSourcePageGeometry:true});
  const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('w:sz w:val="40"');expect(xml).toContain('w:sz w:val="36"');
  expect(xml).toContain('Measured body');expect(xml).toContain('12.5');
 }finally{await doc.destroy();}
});

it('keeps real PDF source typography and table appearance independent of subsequent live edits before ZIP serialization',async()=>{
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),p=pdf.addPage([612,792]);
 p.drawText('Measured body text',{x:60,y:720,size:11,font});
 for(const y of [550,580,610])p.drawLine({start:{x:60,y},end:{x:360,y},thickness:.5});
 for(const x of [60,180,360])p.drawLine({start:{x,y:550},end:{x,y:610},thickness:.5});
 for(const [x,y,text] of [[68,590,'Item'],[188,590,'Reading'],[68,560,'Pipe'],[188,560,'-12.5']] as const)p.drawText(text,{x,y,size:10,font});
 const doc=await proxy(pdf);
 try{
  const page=(await readNativePageStructure(await doc.getPage(1),doc,signal()))!;
  const input=result([page]),before=JSON.stringify(input);
  const payload=createOcrProjectPayload({documentFingerprint:input.documentFingerprint,result:input});
  const saved=payload.result!.pages[0];
  const liveTable=page.blocks.find(b=>b.type==='table')!,savedTable=saved.blocks.find(b=>b.id===liveTable.id)!;
  const cell=liveTable.rows!.flatMap(r=>r.cells).find(c=>c.text==='-12.5')!;
  const captured=savedTable.rows!.flatMap(r=>r.cells).find(c=>c.id===cell.id)!;
  const body=page.blocks.find(b=>b.text==='Measured body text')!,savedBody=saved.blocks.find(b=>b.id===body.id)!;
  expect(cell.sourceStyle).toBeDefined();expect(cell.sourceStyle!.sourceInsets).toBeDefined();expect(cell.sourceStyle!.borders).toBeDefined();
  // Five critical falsifiers on real extracted source records.
  expect(captured.sourceStyle).not.toBe(cell.sourceStyle);
  expect(captured.sourceStyle!.sourceInsets).not.toBe(cell.sourceStyle!.sourceInsets);
  expect(captured.sourceStyle!.borders).not.toBe(cell.sourceStyle!.borders);
  if(cell.runs?.length){expect(captured.runs).not.toBe(cell.runs);expect(captured.runs![0]).not.toBe(cell.runs[0]);}
  expect(savedBody.nativeTextRuns).not.toBe(body.nativeTextRuns);
  expect(savedBody.nativeTextRuns![0]).not.toBe(body.nativeTextRuns![0]);
  const snapshot=JSON.stringify(payload.result);
  expect(JSON.stringify(input)).toBe(before);
  cell.sourceStyle!.sourceInsets!.left=999;cell.sourceStyle!.bold=!cell.sourceStyle!.bold;
  const side=Object.values(cell.sourceStyle!.borders!).find(Boolean);if(side)side.width=99;
  if(cell.runs?.length)cell.runs[0].text='Edited live cell';
  body.nativeTextRuns![0].fontSizePt=30;body.rect.x=999;
  // General falsifiers: actual archive capture remains stable, and re-open
  // retains the exact captured result rather than the subsequent live edit.
  expect(JSON.stringify(payload.result)).toBe(snapshot);
  const zip=new JSZip();await writeOcrProjectPayloadToZip(zip,payload);
  const reopened=await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'})));
  expect(JSON.stringify(reopened!.result)).toBe(snapshot);
 }finally{await doc.destroy();}
});
