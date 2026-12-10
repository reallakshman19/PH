import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts,degrees} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from '../../document-source/nativePageStructure';
import {exportPdfHubWriterProject,importPdfHubWriterProject} from '../../writer-v2/export/projectZip';
import {exportWriterDocx} from '../../writer-v2/export/writerDocxExporter';
import {createOcrProjectPayload} from '../ocrProjectCodec';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from '../ocrCorrections';
import {buildOcrSearchIndex} from '../ocrSearchIndex';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import type {OcrDocumentResult,OcrAnyBlock,OcrPageResult} from '../types';
const rect={x:40,y:300,width:260,height:20};
const source=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'ir-persistent-semantics',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',pages,diagnostics:[]});
const sheet=(block:OcrAnyBlock):OcrPageResult=>({status:'success',pageIndex:0,pageNumber:1,width:600,height:700,geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,700],structureReadingOrder:true,blocks:[block]});
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main',m='http://schemas.openxmlformats.org/officeDocument/2006/math';
const tags=(dom:Document,ns:string,name:string)=>Array.from(dom.getElementsByTagNameNS(ns,name));
async function parse(bytes:Uint8Array){
 const xml=await(await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
 const dom=new DOMParser().parseFromString(xml,'application/xml');
 return {dom,text:[...tags(dom,w,'t'),...tags(dom,m,'t')].map(n=>n.textContent).join(''),math:tags(dom,m,'oMath').length};
}
async function reopen(raw:OcrDocumentResult,bytes:Uint8Array,corrections:ReturnType<typeof createOcrCorrection>[]=[]){
 const derived=applyOcrCorrectionsToDocument(raw,corrections);
 const elements=convertOcrDocumentToWriterElements(derived,{now:raw.createdAt}).elements;
 const archived=await exportPdfHubWriterProject({originalPdfBytes:bytes,documentFingerprint:raw.documentFingerprint,elements,
  ocrProject:createOcrProjectPayload({documentFingerprint:raw.documentFingerprint,result:raw,corrections})});
 const restored=await importPdfHubWriterProject(archived.bytes);
 expect(restored.originalPdfBytes).toEqual(bytes);
 expect(restored.elements.map(e=>[e.id,e.plainText,e.editorStateJson,e.sourceEquationText])).toEqual(elements.map(e=>[e.id,e.plainText,e.editorStateJson,e.sourceEquationText]));
 expect(restored.ocrProject?.corrections).toEqual(corrections);
 return restored;
}
async function carrier(){
 // The following language/math inputs are supplied structured readings, not
 // claims that an OCR engine recognized these glyphs. Test real persistence
 // and publication, with an actual PDF source archive member.
 const pdf=await PDFDocument.create();pdf.addPage([600,700]);return pdf.save();
}
const expressions=['F = m × a','P = F / A','σ = M / Z','Q = A × v','T ≥ 0','Δ = α × L','A = π × r','p ≤ 10','x^2 + y^2','\\frac{a}{b}'];
describe('persistent OCR and Writer semantics with actual project archive',()=>{
 for(const [i,expression] of expressions.entries())it('equation '+(i+1)+' survives reopen; correction invalidates stale math',async()=>{
  const block:OcrAnyBlock={id:'eq',type:'equation',rect,latex:expression,latexVerified:true,...(i%2?{text:expression}:{})};
  const raw=source([sheet(block)]),before=JSON.stringify(raw),bytes=await carrier();
  const baseline=await reopen(raw,bytes);
  const original=await parse((await exportWriterDocx({elements:baseline.elements})).bytes);
  expect(original.text).toBe(expression);expect(original.math).toBe(i<8?1:0);
  const corrected='Corrected relation '+(i+1);
  const c=createOcrCorrection({id:'correct',documentFingerprint:raw.documentFingerprint,pageIndex:0,targetType:'block',targetId:'eq',originalText:expression,correctedText:corrected,bbox:rect});
  const saved=await reopen(raw,bytes,[c]),restoredRaw=saved.ocrProject!.result!;
  const derived=applyOcrCorrectionsToDocument(restoredRaw,saved.ocrProject!.corrections);
  expect(derived.pages[0].blocks[0]).toMatchObject({text:corrected,latexVerified:false,verificationStatus:'draft'});
  expect(derived.pages[0].blocks[0].latex).toBeUndefined();
  const direct=await parse((await exportOcrDocumentDocx(derived)).bytes);
  const writer=await parse((await exportWriterDocx({elements:saved.elements})).bytes);
  expect([direct.text,writer.text]).toEqual([corrected,corrected]);expect([direct.math,writer.math]).toEqual([0,0]);
  expect(buildOcrSearchIndex({document:derived,corrections:[c]}).items.every(x=>x.text!==expression)).toBe(true);
  expect(JSON.stringify(raw)).toBe(before);
 });
 for(const [reading,rtl] of [['压力 12.50 MPa',false],['ضغط 12.50 MPa',true],['לחץ 12.50 MPa',true],['அழுத்தம் 12.50 MPa',false],['圧力 12.50 MPa',false],['Давление 12.50 MPa',false]] as const)it('language '+reading+' retains reading and bidi in actual reopened Writer',async()=>{
  const raw=source([sheet({id:'lang',type:'paragraph',rect,text:reading})]);
  const saved=await reopen(raw,await carrier());
  for(const out of [await exportWriterDocx({elements:saved.elements}),await exportOcrDocumentDocx(saved.ocrProject!.result!)]){
   const parsed=await parse(out.bytes);expect(parsed.text).toBe(reading);expect(tags(parsed.dom,w,'bidi').length>0).toBe(rtl);
  }
 });
 it('six physical page geometries survive actual native PDF extraction, project reopen and source-sized Word publication',async()=>{
  const sizes=[[420,600],[600,420],[595,842],[612,792],[720,520],[500,680]] as const;
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const [i,[width,height]] of sizes.entries()){
   const page=pdf.addPage([width,height]);page.drawText('SECTION-'+i,{x:40,y:height-80,size:12,font});
   if(i===5)page.setRotation(degrees(90));
  }
  const bytes=await pdf.save(),proxy=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
  try{
   const pages:OcrPageResult[]=[];
   for(let i=1;i<=sizes.length;i++)pages.push((await readNativePageStructure(await proxy.getPage(i),proxy,new AbortController().signal))!);
   const raw=source(pages),saved=await reopen(raw,bytes);
   const out=await exportOcrDocumentDocx(saved.ocrProject!.result!,undefined,{preserveSourcePageGeometry:true});
   const parsed=await parse(out.bytes),sections=tags(parsed.dom,w,'pgSz');
   expect(sections).toHaveLength(6);
   const dimensions=sections.map(n=>[Number(n.getAttributeNS(w,'w')),Number(n.getAttributeNS(w,'h'))]);
   expect(dimensions).toEqual(sizes.map(([width,height],i)=>i===5?[height*20,width*20]:[width*20,height*20]));
   expect(parsed.text.match(/SECTION-\d/g)).toEqual(sizes.map((_,i)=>'SECTION-'+i));
  }finally{await proxy.destroy();}
 });
 it('draft or unverified math remains editable plain text even if obsolete verification flag remains true',async()=>{
  for(const verificationStatus of ['draft','unverified'] as const){
   const raw=source([sheet({id:'draft',type:'equation',rect,latex:'F = m × a',latexVerified:true,verificationStatus})]);
   const saved=await reopen(raw,await carrier());
   const parsed=await parse((await exportWriterDocx({elements:saved.elements})).bytes);
   expect(parsed.text).toBe('F = m × a');expect(parsed.math).toBe(0);
  }
 });
});
