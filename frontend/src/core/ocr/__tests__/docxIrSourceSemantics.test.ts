import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from '../ocrCorrections';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import {writerElementsToPortableBlocks} from '../../writer-v2/export/docx/writerElementsToPortableBlocks';
import type {OcrDocumentResult,OcrPageResult,OcrAffineTransform,PdfRect} from '../types';

function result(pages:OcrPageResult[]):OcrDocumentResult{
 return {documentFingerprint:'source-semantic-doc',createdAt:'2026-12-10T00:00:00Z',
  engineId:'tesseract-js',profileId:'default',pages,diagnostics:[]};
}
const variants:{rotation:number;transform:OcrAffineTransform;first:PdfRect;second:PdfRect}[]=[
 {rotation:0,transform:[1,0,0,-1,0,600],first:{x:40,y:500,width:180,height:20},second:{x:40,y:400,width:180,height:20}},
 {rotation:90,transform:[0,1,1,0,0,0],first:{x:100,y:40,width:20,height:180},second:{x:200,y:40,width:20,height:180}},
 {rotation:180,transform:[-1,0,0,1,500,0],first:{x:280,y:100,width:180,height:20},second:{x:280,y:200,width:180,height:20}},
 {rotation:270,transform:[0,-1,-1,0,600,500],first:{x:400,y:380,width:20,height:180},second:{x:300,y:380,width:20,height:180}},
];
function page(v=variants[0],size=16):OcrPageResult{
 return {status:'complete',pageNumber:7,width:500,height:600,orientationDeg:v.rotation,
  viewportTransform:v.transform,geometryProvenance:'pdf-user-space-v2',blocks:[
   {id:'body',type:'paragraph',text:'Engineering body',rect:v.second},
   {id:'heading',type:'heading',text:'Engineering heading',headingLevel:2,nativeFontSizePt:size,rect:v.first},
  ]};
}
describe('DOCX IR A2+C1 — source semantics',()=>{
 for(const variant of variants)for(const size of [8,10,12,16,20,24]){
  it('C1/C2 preserves order and heading size at '+variant.rotation+'° / '+size+'pt',()=>{
   const raw=page(variant,size),before=JSON.stringify(raw);
   const elements=convertOcrDocumentToWriterElements(result([raw])).elements;
   expect(elements.map(e=>e.pageIndex)).toEqual([6,6]);
   expect(elements.map(e=>e.rect)).toEqual([variant.first,variant.second]);
   // Deliberately reverse array: Writer must follow resolved OCR order.
   const blocks=writerElementsToPortableBlocks(elements.slice().reverse()).blocks;
   expect(blocks.map(b=>b.type)).toEqual(['heading','paragraph']);
   const heading=blocks[0];
   if(heading.type!=='heading')throw Error('missing heading');
   expect(heading.children[0].text).toBe('Engineering heading');
   expect(heading.children[0].style.fontSize).toBe(size);
   expect(JSON.stringify(raw)).toBe(before);
  });
 }
 it('C3 exports a selected nonzero source page to native DOCX without dropping text',async()=>{
  const out=await exportOcrDocumentDocx(result([page()]));
  expect(out.fatal).toBe(false);
  expect(out.sourcePageCount).toBe(1);
  const xml=await (await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(xml.match(/Engineering heading|Engineering body/g)).toEqual(['Engineering heading','Engineering body']);
  expect(xml).toContain('w:val="Heading2"');
  expect(xml).toMatch(/<w:sz[^>]*w:val="32"/);
 });
 it('G1 uses explicit pageIndex ahead of inconsistent pageNumber and maintains sparse source identity',()=>{
  const first={...page(),pageIndex:8},second={...page(),pageNumber:12};
  expect(convertOcrDocumentToWriterElements(result([first,second])).elements.map(e=>e.pageIndex)).toEqual([8,8,11,11]);
 });
 it('G2 applies selected-page correction without touching same target on another page',()=>{
  const first=page(),second={...page(),pageNumber:8};
  const raw=result([first,second]),before=JSON.stringify(raw);
  const correction=createOcrCorrection({id:'selected-edit',documentFingerprint:raw.documentFingerprint,
   pageIndex:6,targetId:'body',targetType:'block',originalText:'Engineering body',correctedText:'Corrected body',bbox:first.blocks[0].rect});
  const derived=applyOcrCorrectionsToDocument(raw,[correction]);
  expect(derived.pages[0].blocks[0].text).toBe('Corrected body');
  expect(derived.pages[1].blocks[0].text).toBe('Engineering body');
  expect(JSON.stringify(raw)).toBe(before);
 });
});
