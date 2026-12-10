import {describe,it,expect} from 'vitest';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from '../ocrCorrections';
import {buildOcrSearchIndex,searchOcrIndex} from '../ocrSearchIndex';
import type {OcrDocumentResult,OcrPageResult} from '../types';
const bbox={x:10,y:20,width:50,height:15};
const page=(i:number,text='12.50'):OcrPageResult=>({pageIndex:i,pageNumber:i+1,pageId:'physical-'+i,status:'success',width:600,height:700,
 words:[{id:'reused-word',pageIndex:i,text,normalizedText:text,bbox,confidence:1}],
 blocks:[{id:'reused-block',type:'paragraph',text,rect:bbox,wordIds:['reused-word']}],lines:[],diagnostics:[]});
const source=():OcrDocumentResult=>({documentFingerprint:'source-revision',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',pages:[page(0),page(1)],diagnostics:[]});
const correction=()=>createOcrCorrection({id:'correct',documentFingerprint:'source-revision',pageIndex:0,pageId:'physical-0',targetId:'reused-word',targetType:'word',originalText:'12.50',correctedText:'99.75',bbox});
describe('revision-scoped correction rendering and search share one owner',()=>{
 it('same word ID and reading on two pages does not propagate the correction',()=>{
  const d=source(),c=correction(),before=JSON.stringify(d),fixed=applyOcrCorrectionsToDocument(d,[c]);
  expect(fixed.pages.map(p=>p.words?.[0].text)).toEqual(['99.75','12.50']);
  const index=buildOcrSearchIndex({document:fixed,corrections:[c]});
  expect(searchOcrIndex(index,{text:'99.75'}).every(m=>m.item.pageIndex===0)).toBe(true);
  expect(searchOcrIndex(index,{text:'12.50',pageIndex:1}).length).toBeGreaterThan(0);
  expect(fixed.pages[1].words).toBe(d.pages[1].words);
  expect(JSON.stringify(d)).toBe(before);
 });
 for(const [name,patch] of [
  ['foreign source',{documentFingerprint:'foreign'}],['wrong page identity',{pageId:'wrong'}],
  ['wrong page index',{pageIndex:9}],['wrong target kind',{targetType:'line' as const}],
  ['stale reading',{originalText:'77.00'}],['missing target',{targetId:'missing'}],
 ] as const)it('retains source for '+name,()=>{
  const d=source(),c={...correction(),...patch};
  const fixed=applyOcrCorrectionsToDocument(d,[c]);
  expect(fixed.pages.map(p=>p.words?.[0].text)).toEqual(['12.50','12.50']);
  const index=buildOcrSearchIndex({document:fixed,corrections:[c]});
  expect(searchOcrIndex(index,{text:'99.75'})).toEqual([]);
  expect(index.items.filter(item=>item.source==='ocrCorrection')).toEqual([]);
 });
 it('avoids extra page collection allocation for 500 unaffected pages without changing content',()=>{
  const d={...source(),pages:Array.from({length:500},(_,i)=>page(i))};
  const before=JSON.stringify(d),fixed=applyOcrCorrectionsToDocument(d,[]);
  expect(JSON.stringify(fixed)).toBe(before);
  expect(fixed.pages.every((p,i)=>p.words===d.pages[i].words&&p.blocks===d.pages[i].blocks)).toBe(true);
 });
});
