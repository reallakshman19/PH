import {describe,it,expect} from 'vitest';
import {currentTableReviewOwner,resolveCurrentTableReviewOwner,confirmedTableCorrectionIds} from '../currentTableReviewOwner';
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

import {findOcrReviewCellOwner,listOcrReviewTables} from '../selectOcrReviewTable';
describe('R11 publication and source navigation',()=>{
 const correction={id:'save',targetId:'c',targetType:'tableCell',documentFingerprint:'source',pageIndex:0,pageId:table.pageId,correctedText:'-001.50'};
 it('CF1 latest owner resolves even when prior displayed reading is stale',()=>{const old={...table,rows:[{id:'r',cells:[{id:'c',bbox,text:'old',confidence:1}]}]};expect(resolveCurrentTableReviewOwner(result,old)).toBe(table);expect(currentTableReviewOwner(result,old)).toBeUndefined();});
 it('CF2 applied count verifies actual published reading',()=>{expect(confirmedTableCorrectionIds(result,table,[correction])).toEqual(['save']);expect(confirmedTableCorrectionIds(result,table,[{...correction,correctedText:'new'}])).toEqual([]);});
 it('CF3 foreign document or kind is not reported saved',()=>{expect(confirmedTableCorrectionIds(result,table,[{...correction,documentFingerprint:'foreign'},{...correction,targetType:'word'}])).toEqual([]);});
 it('CF4 source focus matches physical table and cell even when scope differs',()=>{const tables=listOcrReviewTables(result,[8]);expect(findOcrReviewCellOwner(tables,{pageIndex:0,pageId:table.pageId,blockId:'t',cellId:'c'})?.block.id).toBe('t');});
 it('CF5 competing cell owners do not redirect to a false cell',()=>{const tables=listOcrReviewTables({...result,pages:[{...result.pages[0],blocks:[table,{...table,id:'other'}]}]},[0]);expect(findOcrReviewCellOwner(tables,{pageIndex:0,pageId:table.pageId,blockId:'t',cellId:'c'})).toBeUndefined();});
 it('GF1 wrong page and missing cell retain ordinary selection',()=>{const tables=listOcrReviewTables(result,[0]);expect(findOcrReviewCellOwner(tables,{pageIndex:1,pageId:table.pageId,blockId:'t',cellId:'c'})).toBeUndefined();expect(findOcrReviewCellOwner(tables,{pageIndex:0,pageId:table.pageId,blockId:'t',cellId:'missing'})).toBeUndefined();});
 it('GF2 source and correction inputs immutable',()=>{const before=JSON.stringify([result,correction]);confirmedTableCorrectionIds(result,table,[correction]);findOcrReviewCellOwner(listOcrReviewTables(result,[0]),{pageIndex:0,pageId:table.pageId,blockId:'t',cellId:'c'});expect(JSON.stringify([result,correction])).toBe(before);});
});
