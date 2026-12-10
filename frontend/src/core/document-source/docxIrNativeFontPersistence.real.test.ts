import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from './nativePageStructure';
import {standard14Typography} from './nativeStandard14Typography';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from '../ocr/ocrCorrections';
import {convertOcrDocumentToWriterElements} from '../ocr/ocrDocumentToWriterV2';
import {exportPdfHubWriterProject,importPdfHubWriterProject} from '../writer-v2/export/projectZip';
import {exportWriterDocx} from '../writer-v2/export/writerDocxExporter';
import type {OcrDocumentResult} from '../ocr/types';
const variants=[
 [StandardFonts.Helvetica,'Helvetica',false,false],[StandardFonts.HelveticaBold,'Helvetica',true,false],
 [StandardFonts.HelveticaOblique,'Helvetica',false,true],[StandardFonts.HelveticaBoldOblique,'Helvetica',true,true],
 [StandardFonts.TimesRoman,'Times New Roman',false,false],[StandardFonts.TimesRomanBold,'Times New Roman',true,false],
 [StandardFonts.TimesRomanItalic,'Times New Roman',false,true],[StandardFonts.TimesRomanBoldItalic,'Times New Roman',true,true],
 [StandardFonts.Courier,'Courier New',false,false],[StandardFonts.CourierBold,'Courier New',true,false],
 [StandardFonts.CourierOblique,'Courier New',false,true],[StandardFonts.CourierBoldOblique,'Courier New',true,true],
] as const;
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const nodes=(parent:Element,name:string)=>Array.from(parent.getElementsByTagNameNS(ns,name));
const value=(node:Element|undefined)=>node?.getAttributeNS(ns,'val');
const on=(node:Element|undefined)=>!!node&&!['false','0','off'].includes(value(node)??'');
describe('native PDF font fidelity and actual Writer project persistence',()=>{
 for(const [name,family,bold,italic] of variants)for(const size of [10,14])it(name+' '+size+'pt',async()=>{
  const pdf=await PDFDocument.create(),normal=await pdf.embedFont(StandardFonts.Helvetica),selected=await pdf.embedFont(name),page=pdf.addPage([500,600]);
  const prefix='Design value: ',reading='001.50 BAR';
  page.drawText(prefix,{x:40,y:500,size,font:normal});
  page.drawText(reading,{x:40+normal.widthOfTextAtSize(prefix,size),y:500,size,font:selected});
  page.drawText('UNEDITED CONTROL',{x:40,y:420,size:10,font:normal});
  const bytes=await pdf.save(),proxy=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
  try{
   const source=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const block=source.blocks.find(b=>b.text?.includes(reading));expect(block).toBeDefined();
   const run=block!.nativeTextRuns?.find(r=>r.text.includes(reading));expect(run).toMatchObject({fontSizePt:size,fontFamily:family,bold,italic});
   const doc:OcrDocumentResult={documentFingerprint:'ir-font-'+name+'-'+size,engineId:'tesseract-js',profileId:'default',createdAt:'2026-12-10',pages:[source],diagnostics:[]};
   const before=JSON.stringify(doc);
   const correction=createOcrCorrection({id:'edit',documentFingerprint:doc.documentFingerprint,pageIndex:0,targetId:block!.id,targetType:'block',originalText:block!.text!,correctedText:block!.text!.replace('001.50','009.75'),bbox:block!.rect});
   const corrected=applyOcrCorrectionsToDocument(doc,[correction]);
   const elements=convertOcrDocumentToWriterElements(corrected,{now:doc.createdAt}).elements;
   const saved=await exportPdfHubWriterProject({originalPdfBytes:bytes,documentFingerprint:doc.documentFingerprint,elements});
   const reopened=await importPdfHubWriterProject(saved.bytes);
   expect(reopened.originalPdfBytes).toEqual(bytes);
   expect(reopened.elements.map(e=>[e.id,e.plainText,e.editorStateJson])).toEqual(elements.map(e=>[e.id,e.plainText,e.editorStateJson]));
   const out=await exportWriterDocx({elements:reopened.elements});
   expect(out.fatal).toBe(false);
   const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   const document=new DOMParser().parseFromString(xml,'application/xml');
   const runs=Array.from(document.getElementsByTagNameNS(ns,'r'));
   const edited=runs.find(r=>nodes(r,'t').map(t=>t.textContent).join('').includes('009.75 BAR'));
   expect(edited).toBeDefined();
   expect(nodes(edited!,'rFonts')[0]?.getAttributeNS(ns,'ascii')).toBe(family);
   expect(value(nodes(edited!,'sz')[0])).toBe(String(size*2));
   expect(on(nodes(edited!,'b')[0])).toBe(bold);expect(on(nodes(edited!,'i')[0])).toBe(italic);
   expect(xml).toContain('UNEDITED CONTROL');expect(xml).not.toContain('001.50 BAR');
   expect(JSON.stringify(doc)).toBe(before);
  }finally{await proxy.destroy();}
 },30000);
 it('does not infer weight from a generic or unresolved font',()=>{
  for(const v of [undefined,null,{}, {name:'Unknown-Bold'},{fontFamily:'serif',bold:true},{name:'Helvetica;bad'}])expect(standard14Typography(v)).toBeUndefined();
 });
});
