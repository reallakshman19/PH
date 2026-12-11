import {describe,it,expect} from 'vitest';
import {mergeMixedOcrPage} from './ocrMixedPageResult';
import type {OcrWord,OcrTableBlock,OcrPageResult} from './types';
const box={x:20,y:20,width:80,height:20};
const word=(id:string,text:string):OcrWord=>({id,text,normalizedText:text,pageIndex:0,confidence:1,bbox:box});
const table=(id:string,w:OcrWord):OcrTableBlock=>({id,type:'table',rect:box,wordIds:[w.id],rows:[{id:id+'r',cells:[{id:id+'c',wordIds:[w.id],text:w.text,bbox:box,confidence:1}]}]});
const page=(w:OcrWord,b:OcrTableBlock):OcrPageResult=>({pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',words:[w],blocks:[b]});
describe('mixed table cell ownership',()=>{
 it('CF: different signed table readings retain both physical cell owners',()=>{
  const n=word('n','+12.50'),r=word('r','−12.50');
  const result=mergeMixedOcrPage(page(n,table('native',n)),page(r,table('raster',r)));
  expect(result.words?.map(w=>w.id)).toEqual(['n','r']);
  expect(result.blocks.map(b=>(b as OcrTableBlock).rows[0].cells[0].wordIds)).toEqual([['n'],['r']]);
 });
 it('GF: equivalent cell matrices still coalesce',()=>{
  const n=word('n','12.50'),r=word('r','12.50');
  const result=mergeMixedOcrPage(page(n,table('native',n)),page(r,table('raster',r)));
  expect(result.blocks.map(b=>b.id)).toEqual(['native']);
  expect(result.words?.map(w=>w.id)).toEqual(['n']);
 });
});
