// @vitest-environment node
import * as lib from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {describe,expect,it} from 'vitest';
import {buildExistingTextSpan} from '@/core/existing-text/model';
import {listNativeTextSourceItems} from '@/core/existing-text/nativeTextSourceCatalog';
import {findParagraphForSpan} from '@/core/existing-text/paragraphClusterer';
import {readExistingTextPageContentStreams} from './PdfLibExistingTextContentStreams';
import {applyExistingTextParagraphReplacementToDocument} from './PdfLibExistingTextParagraphReconstruction';
import {evaluateExistingTextUiCapability} from './PdfLibExistingTextUiEvaluation';
import {validateReplaceExistingTextCommandPayload} from '@/core/existing-text/commandValidation';
import {applySimpleExistingTextReplacementToDocument} from './PdfLibExistingTextReplacement';

const context={revisionId:'baseline-revision',pageId:'page-a',pageIndex:0};
async function fixture(x=72){
 const doc=await lib.PDFDocument.create(),page=doc.addPage([612,792]);
 const font=await doc.embedFont(lib.StandardFonts.Helvetica);
 page.drawText('ABCAE',{font,size:12,x,y:642});
 page.drawText('NEIGHBOR',{font,size:12,x:72,y:615});
 const other=doc.addPage([612,792]);other.drawText('CONTROL',{font,size:12,x:72,y:700});
 const bytes=await doc.save();
 const content=await readExistingTextPageContentStreams(bytes,0);
 const item=listNativeTextSourceItems(content,context).find(row=>row.text==='ABCAE');
 if(!item)throw Error('Missing physical source text');
 const span=buildExistingTextSpan(context,item);
 return {bytes,span,document:await lib.PDFDocument.load(bytes)};
}
async function read(bytes:Uint8Array){
 const pdf=await getDocument({data:bytes.slice()}).promise;
 try{
  const rows=(await (await pdf.getPage(1)).getTextContent()).items.flatMap(item=>'str' in item?[{text:item.str,x:item.transform[4],y:item.transform[5]}]:[]);
  const control=(await (await pdf.getPage(2)).getTextContent()).items.flatMap(item=>'str' in item?[item.str]:[]).join('');
  return {rows,control};
 }finally{await pdf.destroy();}
}
describe('physical native row and measured reconstruction',()=>{
 it('uses the actual source-object writer for a Unicode replacement',async()=>{
  const {bytes,span,document}=await fixture();
  const replacementText='ABCAEø';
  const plan=await evaluateExistingTextUiCapability({pdfBytes:bytes,currentRevisionId:context.revisionId,span,replacementText});
  if(plan.status!=='native')throw Error(JSON.stringify(plan));
  expect(plan.intent.nativeFontEdit).toBe(true);
  expect(validateReplaceExistingTextCommandPayload({schemaVersion:1,span,intent:plan.intent,provenance:plan.provenance},context.revisionId)).toEqual([]);
  await applySimpleExistingTextReplacementToDocument(document,lib,{currentRevisionId:context.revisionId,span,intent:plan.intent,provenance:plan.provenance});
  const after=await read(await document.save());
  expect(after.rows.filter(row=>Math.abs(row.y-642)<.01).map(row=>row.text).join('')).toBe(replacementText);
  expect(after.rows.find(row=>row.text==='NEIGHBOR')).toEqual({text:'NEIGHBOR',x:72,y:615});
  expect(after.control).toBe('CONTROL');
 });
 it('preserves a wider single line when source layout reconstruction is needed',async()=>{
  const {span,document}=await fixture();
  const paragraph=findParagraphForSpan(span,[span]);
  const replacementText='WWWWWWø';
  const result=await applyExistingTextParagraphReplacementToDocument(document,lib,{currentRevisionId:context.revisionId,paragraph,
   intent:{schemaVersion:1,paragraphId:paragraph.paragraphId,pageIndex:0,originalText:paragraph.fullText,replacementText,
    layoutMode:'preserve-source-lines',styleOverride:{fontFamily:'Helvetica'}}});
  expect(result.reflowedLineCount).toBe(1);
  const after=await read(await document.save());
  expect(after.rows.filter(row=>Math.abs(row.y-642)<.01).map(row=>row.text).join('')).toBe(replacementText);
  expect(after.rows.find(row=>row.text==='NEIGHBOR')).toEqual({text:'NEIGHBOR',x:72,y:615});
  expect(after.control).toBe('CONTROL');
 });
 it('does not silently wrap a row that cannot fit within the visible page',async()=>{
  const {span,document}=await fixture(560);
  const paragraph=findParagraphForSpan(span,[span]);
  const replacementText='WWWWWWWWWWø';
  await expect(applyExistingTextParagraphReplacementToDocument(document,lib,{currentRevisionId:context.revisionId,paragraph,
   intent:{schemaVersion:1,paragraphId:paragraph.paragraphId,pageIndex:0,originalText:paragraph.fullText,replacementText,
    layoutMode:'preserve-source-lines',styleOverride:{fontFamily:'Helvetica'}}})).rejects.toThrow(/visible page/i);
  const after=await read(await document.save());
  expect(after.rows.filter(row=>Math.abs(row.y-642)<.01).map(row=>row.text).join('')).toBe('ABCAE');
  expect(after.control).toBe('CONTROL');
 });
});
