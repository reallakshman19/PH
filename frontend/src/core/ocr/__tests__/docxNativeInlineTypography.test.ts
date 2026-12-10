import {describe,it,expect} from 'vitest';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { readNativePageStructure } from '../../document-source/nativePageStructure';
import { applyOcrCorrectionsToDocument,createOcrCorrection } from '../ocrCorrections';
import { editNativeTextRuns } from '../nativeOcrTextRuns';
import { exportOcrDocumentDocx } from '../export/exportOcrDocumentDocx';
import { convertOcrDocumentToWriterElements,convertOcrDocumentToWriterElementsAsync } from '../ocrDocumentToWriterV2';
import type {OcrDocumentResult} from '../types';
describe('native measured inline typography and correction ownership',()=>{
 it('replacing an entire value at a run boundary keeps the value font, not the previous label font',()=>{
  const source=[{text:'Pressure ',fontSizePt:11},{text:'12.50 bar',fontSizePt:15}];
  expect(editNativeTextRuns('Pressure 12.50 bar',source,'Pressure 99.25 bar')).toEqual([
   {text:'Pressure ',fontSizePt:11},{text:'99.25 bar',fontSizePt:15},
  ]);
 });
 it('recognizes different measured sizes on a real PDF line, retains correction and native Word runs',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),page=pdf.addPage([500,600]);
  const first='Pressure ',second='12.50 bar';
  page.drawText(first,{x:40,y:500,size:11,font});
  page.drawText(second,{x:40+font.widthOfTextAtSize(first,11),y:500,size:15,font});
  page.drawText('Reference line remains independent',{x:40,y:440,size:11,font});
  const proxy=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
  try{
   const source=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const block=source.blocks.find(b=>b.text?.includes('Pressure')&&b.text?.includes('12.50'));
   expect(block).toBeDefined();
   expect(block!.nativeTextRuns?.map(r=>r.fontSizePt)).toEqual([11,15]);
   const raw:OcrDocumentResult={documentFingerprint:'inline-native-real',engineId:'tesseract-js',profileId:'default',createdAt:'2026-12-10',diagnostics:[],pages:[source]};
   const original=JSON.stringify(raw),correction=createOcrCorrection({id:'pressure-correction',documentFingerprint:raw.documentFingerprint,pageIndex:0,targetId:block!.id,targetType:'block',originalText:block!.text!,correctedText:block!.text!.replace('12.50','13.75'),bbox:block!.rect});
   const corrected=applyOcrCorrectionsToDocument(raw,[correction]);
   const edited=corrected.pages[0].blocks.find(b=>b.id===block!.id)!;
   expect(edited.nativeTextRuns?.map(r=>r.fontSizePt)).toEqual([11,15]);
   expect(edited.nativeTextRuns?.map(r=>r.text).join('')).toBe(edited.text);
   const out=await exportOcrDocumentDocx(corrected),xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   expect(xml).toContain('13.75 bar');expect(xml).not.toContain('12.50 bar');expect(xml).toContain('w:val="22"');expect(xml).toContain('w:val="30"');
   expect(JSON.stringify(raw)).toBe(original);
   const stale=applyOcrCorrectionsToDocument(raw,[{...correction,originalText:'Unrelated old reading'}]);
   expect(stale.pages[0].blocks.find(b=>b.id===block!.id)?.text).toBe(block!.text);
   expect(stale.pages[0].diagnostics?.some(d=>d.message.includes('no longer matches'))).toBe(true);
   expect(stale.diagnostics.some(d=>d.correctionId===correction.id)).toBe(false);
   const sync=convertOcrDocumentToWriterElements(corrected,{now:raw.createdAt}),async=await convertOcrDocumentToWriterElementsAsync(corrected,{now:raw.createdAt});
   expect(async.elements.map(({plainText,editorStateJson})=>({plainText,editorStateJson}))).toEqual(sync.elements.map(({plainText,editorStateJson})=>({plainText,editorStateJson})));
  }finally{await proxy.destroy();}
 });
});
