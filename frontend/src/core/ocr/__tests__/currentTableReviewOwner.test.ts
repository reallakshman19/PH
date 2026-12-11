import {describe,it,expect} from 'vitest';
import {currentTableReviewOwner} from '../currentTableReviewOwner';
import type {OcrTableBlock,OcrDocumentResult} from '../types';
const bbox={x:10,y:10,width:30,height:20};
const table:OcrTableBlock={type:'table',id:'t',pageIndex:0,pageId:'p0',rect:bbox,rows:[{id:'r',cells:[{id:'c',bbox,text:'-001.50',confidence:1}]}]};
const result:OcrDocumentResult={documentFingerprint:'source',createdAt:'2026-12-11',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{pageIndex:0,pageNumber:1,pageId:'p0',status:'success',blocks:[table]}]};
describe('current review owner',()=>{
 it('matches exact current table',()=>expect(currentTableReviewOwner(result,table)).toBe(table));
 it('rejects stale reading',()=>expect(currentTableReviewOwner(result,{...table,rows:[{id:'r',cells:[{id:'c',bbox,text:'002',confidence:1}]}]})).toBeUndefined());
 it('rejects stale physical page',()=>expect(currentTableReviewOwner(result,{...table,pageId:'p1'})).toBeUndefined());
 it('rejects duplicate table',()=>expect(currentTableReviewOwner({...result,pages:[{...result.pages[0],blocks:[table,table]}]},table)).toBeUndefined());
});
