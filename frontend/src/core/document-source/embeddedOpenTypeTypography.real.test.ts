import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {PDFDocument,PDFDict,PDFName} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {loadArchivalFontkit} from '../pdfa/lazyFontkit';
import {embeddedOpenTypeTypography} from './embeddedOpenTypeTypography';
import {explicitBundledFaceTypography} from './nativeStandard14Typography';
import {readNativePageStructure} from './nativePageStructure';
import {convertOcrDocumentToWriterElements} from '../ocr/ocrDocumentToWriterV2';
import {exportWriterDocx} from '../writer-v2/export/writerDocxExporter';
import type {OcrDocumentResult} from '../ocr/types';
import JSZip from 'jszip';
const fixture=(style:string)=>new Uint8Array(readFileSync(resolve(process.cwd(),'src/core/pdf-fonts/assets/expanded/Carlito-'+style+'.ttf')));
describe('anonymous CID native font identity',()=>{
 for(const [style,bold,italic] of [['Regular',false,false],['Bold',true,false],['Italic',false,true],['BoldItalic',true,true]] as const)it('recovers embedded '+style+' through real PDF and Word',async()=>{
  const original=fixture(style);
  expect(embeddedOpenTypeTypography(original)).toMatchObject({fontFamily:'Carlito',bold,italic});
  const pdf=await PDFDocument.create();pdf.registerFontkit(await loadArchivalFontkit());
  const font=await pdf.embedFont(original,{subset:false});const page=pdf.addPage([400,500]);
  page.drawText('Design value 012.50',{x:30,y:410,font,size:12});
  const encoded=await pdf.save();
  const aliased=await PDFDocument.load(encoded);
  for(const [,obj] of aliased.context.enumerateIndirectObjects())if(obj instanceof PDFDict){
   for(const key of ['BaseFont','FontName'])if(obj.has(PDFName.of(key)))obj.set(PDFName.of(key),PDFName.of('CIDFont+F3'));
  }
  const proxy=await getDocument({data:(await aliased.save()).slice(),fontExtraProperties:true,useSystemFonts:true}).promise;
  try{
   const source=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const run=source.blocks.flatMap(b=>b.nativeTextRuns??[]).find(r=>r.text.includes('012.50'));
   expect(run).toMatchObject({fontFamily:'Carlito',bold,italic,fontSizePt:12});
   const doc:OcrDocumentResult={documentFingerprint:'anonymous-cid-'+style,engineId:'tesseract-js',profileId:'default',createdAt:'2026-12-10',pages:[source],diagnostics:[]};
   const result=await exportWriterDocx({elements:convertOcrDocumentToWriterElements(doc,{now:doc.createdAt}).elements});
   expect(result.fatal).toBe(false);
   const xml=await(await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');
   expect(xml).toContain('Carlito');expect(xml).toContain('012.50');
  }finally{await proxy.destroy();}
 },30000);
 it('rejects truncated and malformed SFNT metadata without guessing a font',()=>{
  const bytes=fixture('Regular');
  for(const len of [0,4,11,12,32])expect(embeddedOpenTypeTypography(bytes.subarray(0,len))).toBeUndefined();
  const corrupted=bytes.slice();new DataView(corrupted.buffer).setUint16(4,65535);
  expect(embeddedOpenTypeTypography(corrupted)).toBeUndefined();
 });
});

describe('explicit physical catalog faces without extra PDF.js metadata',()=>{
 for(const style of ['Regular','Bold','Italic','BoldItalic'] as const)it('preserves the actual IBM Plex Sans '+style+' face through native PDF extraction',async()=>{
  const bytes=new Uint8Array(readFileSync(resolve(process.cwd(),'src/core/pdf-fonts/assets/ibm-plex/IBMPlexSans-'+style+'.ttf')));
  const kit=await loadArchivalFontkit(),outline=kit.create(bytes),pdf=await PDFDocument.create();pdf.registerFontkit(kit);
  if(!outline.postscriptName)throw Error('Physical fixture must declare its PostScript face');
  const font=await pdf.embedFont(bytes,{subset:true,customName:outline.postscriptName});
  pdf.addPage([400,500]).drawText('Physical catalog face',{x:40,y:400,font,size:12});
  const proxy=await getDocument({data:(await pdf.save()).slice(),fontExtraProperties:false,useSystemFonts:true}).promise;
  try{
   const page=await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal);
   expect(page?.blocks.flatMap(b=>b.nativeTextRuns??[])).toContainEqual({text:'Physical catalog face',fontSizePt:12,fontFamily:'IBM Plex Sans',bold:style.includes('Bold'),italic:style.includes('Italic')});
  }finally{await proxy.destroy();}
 });
 it('does not mistake unknown or alternate names for known faces',()=>{
  for(const name of ['IBMPlexSansCondensed','IBMPlexSans-Light','NotoSansTamil','F3','UnknownFont'])expect(explicitBundledFaceTypography({name})).toBeUndefined();
 });
});
