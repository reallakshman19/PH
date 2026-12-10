import { describe,it,expect } from 'vitest';
import { PDFDocument,StandardFonts,degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { readNativePageStructure } from './nativePageStructure';
import { exportOcrDocumentDocx } from '../ocr/export/exportOcrDocumentDocx';
import { convertOcrDocumentToWriterElements } from '../ocr/ocrDocumentToWriterV2';
import { sortWriterElementsForDocx } from '../writer-v2/export/docx/sortWriterElementsForDocx';
import type { OcrDocumentResult,OcrPageResult } from '../ocr/types';

const signal=()=>new AbortController().signal;
async function fixture(){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 const page=pdf.addPage([600,800]);
 const heading='ENGINEERING DESIGN AND LOAD REQUIREMENTS';
 page.drawText(heading,{x:40,y:730,size:20,font});
 for(const [x,prefix] of [[40,'LEFT'],[330,'RIGHT']] as const){
  for(let i=0;i<3;i++)page.drawText(prefix+' '+(i+1)+' measured content remains editable.',{x,y:670-i*15,size:10,font});
 }
 page.drawText('Table 1: Reference',{x:40,y:550,size:10,font});
 page.drawText('ROTATED',{x:575,y:250,size:10,font,rotate:degrees(90)});
 pdf.addPage([600,800]);const last=pdf.addPage([600,800]);last.drawText('FINAL PAGE',{x:40,y:700,size:12,font});
 return {heading,doc:await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise};
}
function result(pages:OcrPageResult[]):OcrDocumentResult{return {documentFingerprint:'real-native-prose',engineId:'tesseract-js',profileId:'balanced',createdAt:'2026-12-09T00:00:00.000Z',pages,diagnostics:[]};}
describe('native page layout and existing Word export',()=>{
 it('separates same-baseline columns, retains heading and rotated text, and assigns every run once',async()=>{
  const {doc,heading}=await fixture();
  try{
   const page=await readNativePageStructure(await doc.getPage(1),doc,signal());
   expect(page?.structureReadingOrder).toBe(true);
   const blocks=page!.blocks;
   expect(blocks.find(b=>b.text===heading)?.type).toBe('heading');
   expect(blocks.some(b=>b.text?.includes('LEFT')&&b.text?.includes('RIGHT'))).toBe(false);
   const left=blocks.findIndex(b=>b.text?.includes('LEFT 1')),right=blocks.findIndex(b=>b.text?.includes('RIGHT 1'));
   expect(left).toBeGreaterThanOrEqual(0);expect(right).toBeGreaterThan(left);
   expect(blocks.some(b=>b.text==='ROTATED')).toBe(true);
   const ids=blocks.flatMap(b=>b.wordIds??[]);
   expect(new Set(ids).size).toBe(ids.length);expect(ids.length).toBe(page!.words!.length);
   const converted=convertOcrDocumentToWriterElements(result([page!]));
   expect(sortWriterElementsForDocx(converted.elements).map(e=>e.plainText)).toEqual(blocks.map(b=>b.text));
  }finally{await doc.destroy();}
 });
 it('preserves blank source pages and actual Word heading and reading order',async()=>{
  const {doc,heading}=await fixture();
  try{
   const pages:OcrPageResult[]=[];
   for(let p=1;p<=3;p++)pages.push((await readNativePageStructure(await doc.getPage(p),doc,signal()))!);
   expect(pages[1].blocks).toEqual([]);
   const out=await exportOcrDocumentDocx(result(pages),'Native layout');
   expect(out.fatal).toBe(false);expect(out.sourcePageCount).toBe(3);
   const xml=await (await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   expect(xml).toContain(heading);expect(xml).toContain('FINAL PAGE');
   expect(xml).toMatch(/Heading1|Heading2/);
   expect(xml.match(/w:type="page"/g)).toHaveLength(2);
   expect(xml.indexOf('LEFT 3')).toBeLessThan(xml.indexOf('RIGHT 1'));
   const sparse=await exportOcrDocumentDocx(result([pages[0],pages[2]]));
   expect(sparse.sourcePageCount).toBe(2);
   expect(sparse.blockResult.blocks.filter(b=>b.type==='pageBreak')).toHaveLength(1);
  }finally{await doc.destroy();}
 });
});
