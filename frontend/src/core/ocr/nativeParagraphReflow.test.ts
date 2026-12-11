import {describe,it,expect} from 'vitest';
import {reflowSourceParagraph} from './nativeOcrTextRuns';
import type {OcrBlock} from './types';
const block:OcrBlock={id:'p',pageIndex:0,type:'paragraph',rect:{x:20,y:20,width:120,height:40},source:'native-pdf',lineIds:['l1','l2'],text:'Design pressure\n12.50 MPa',nativeTextRuns:[{text:'Design pressure',bold:true},{text:'\n'},{text:'12.50 MPa'}]};
describe('source-owned auto-flow paragraphs',()=>{
 it('CF: joins physical line wrap without losing styled runs or source owners',()=>{
  const result=reflowSourceParagraph(block);
  expect(result.text).toBe('Design pressure 12.50 MPa');
  expect(result.nativeTextRuns?.[0]).toEqual(block.nativeTextRuns?.[0]);
  expect(result.lineIds).toEqual(block.lineIds);
  expect(block.text).toBe('Design pressure\n12.50 MPa');
 });
 it('GF: leaves hyphen ambiguity, explicit note and unowned lines intact',()=>{
  for(const text of ['PS-\n0017','• Note\nvalue','Design\tpressure\n12.50']){
   const p={...block,text,nativeTextRuns:[{text}]};expect(reflowSourceParagraph(p)).toBe(p);
  }
  const p={...block,lineIds:['l1']};expect(reflowSourceParagraph(p)).toBe(p);
 });
});
