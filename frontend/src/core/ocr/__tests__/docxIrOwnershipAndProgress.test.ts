import {describe,it,expect} from 'vitest';
import {measuredColumnGutters} from '../tables/ocrColumnGutters';
import {equivalentMixedTableOwners} from '../ocrMixedTableOwnership';
import {mergeMixedOcrPage} from '../ocrMixedPageResult';
import {sameOcrProgressEvidence} from '../ocrProgressEvidence';
import {createQueuedOcrJob} from '../ocrJobTypes';
import {useOcrStore} from '../ocrStore';
import {useSessionStore} from '../../session/store';
import type {OcrDocumentResult,OcrPageResult,OcrTableBlock} from '../types';

const rect=(x:number,y:number,width:number,height:number)=>({x,y,width,height});
function table(id:string,dx=0,dy=0,values=[['TAG','PRESSURE','TEMP'],['P01','001.50','-40']]):OcrTableBlock{
 return {id,type:'table',rect:rect(dx,dy,150,40),rows:values.map((row,r)=>({id:id+'r'+r,cells:row.map((text,c)=>({id:id+r+':'+c,text,confidence:1,bbox:rect(dx+c*50,dy+r*20,50,20)}))}))};
}
const page=(blocks:OcrPageResult['blocks'],index=0):OcrPageResult=>({pageNumber:index+1,pageIndex:index,status:'success',geometryProvenance:'pdf-user-space-v2',width:600,height:700,blocks});
describe('canonical measured gutter intervals',()=>{
 it('uses one separator per empty corridor despite differing token widths and blank positions',()=>{
  const rows=[[{x:40,width:25},{x:170,width:60},{x:300,width:30}],
   [{x:40,width:18},{x:170,width:22},{x:300,width:18}],
   [{x:40,width:28},{x:300,width:21}]];
  const original=JSON.stringify(rows),expected=[{xMin:40,xMax:119},{xMin:119,xMax:265},{xMin:265,xMax:330}];
  expect(measuredColumnGutters(rows,12)).toEqual(expected);
  expect(measuredColumnGutters(rows.slice().reverse().map(row=>row.slice().reverse()),12)).toEqual(expected);
  expect(JSON.stringify(rows)).toBe(original);
 });
 it('does not invent a separator through actual text or a one-row gap',()=>{
  expect(measuredColumnGutters([[{x:0,width:10},{x:80,width:10}],[{x:0,width:90}]],12)).toEqual([]);
  expect(measuredColumnGutters([[{x:0,width:10},{x:80,width:10}],[{x:0,width:10}]],12)).toEqual([]);
 });
});
describe('mixed table ownership with unique physical source evidence',()=>{
 const cases=[
  ['exact',0,0,'001.50',1,1],['small horizontal drift',1,0,'001.50',1,1],
  ['small vertical drift',0,1,'001.50',1,1],['combined drift',1,1,'001.50',1,1],
  ['same values elsewhere',200,0,'001.50',1,0],['different physical row',0,60,'001.50',1,0],
  ['changed sign',0,0,'-001.50',1,0],['changed precision',0,0,'001.5',1,0],
  ['leading zero change',0,0,'1.50',1,0],['different merged span',0,0,'001.50',2,0],
  ['case change',0,0,'001.50',1,0],['ambiguous native owner',0,0,'001.50',1,0],
 ] as const;
 for(const [name,x,y,value,span,count] of cases)it(name,()=>{
  const native=table('native'),raster=table('raster',x,y,[['TAG','PRESSURE','TEMP'],[name==='case change'?'p01':'P01',value,'-40']]);
  raster.rows[1].cells[1].colSpan=span;
  const source=name==='ambiguous native owner'?[native,table('second')]:[native];
  const before=JSON.stringify([source,raster]);
  expect(equivalentMixedTableOwners(source,[raster]).size).toBe(count);
  const merged=mergeMixedOcrPage(page(source),page([raster]));
  expect(merged.blocks.filter(b=>b.type==='table')).toHaveLength(source.length+1-count);
  expect(JSON.stringify([source,raster])).toBe(before);
 });
});
describe('progress evidence and revision isolation',()=>{
 const source=():OcrDocumentResult=>({documentFingerprint:'ir-progress-source',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',pages:[page([table('table')])],diagnostics:[]});
 it('only immutable counter-only updates reuse evidence',()=>{
  const initial=source();expect(sameOcrProgressEvidence(initial,{...initial,createdAt:'2026-12-11',pages:[...initial.pages]})).toBe(true);
 });
 for(const [name,change] of [
  ['revision', (d:OcrDocumentResult)=>({...d,documentFingerprint:'different'})],
  ['replacement',(d:OcrDocumentResult)=>({...d,pages:[page([table('changed')])]})],
  ['additional page',(d:OcrDocumentResult)=>({...d,pages:[...d.pages,page([],1)]})],
  ['profile',(d:OcrDocumentResult)=>({...d,profileId:'other'})],
  ['diagnostic',(d:OcrDocumentResult)=>({...d,diagnostics:[{level:'warning' as const,code:'INVALID_OCR_RESULT' as const,message:'new reading warning'}]})],
  ['coverage',(d:OcrDocumentResult)=>({...d,coverage:{...d.coverage,revisionId:'other'} as OcrDocumentResult['coverage']})],
 ] as const)it('rebuild for '+name,()=>{const initial=source();expect(sameOcrProgressEvidence(initial,change(initial))).toBe(false);});
 it('keeps search and corrected result identity while updating real job counters, and rebuilds for replacement',()=>{
  useOcrStore.getState().clearOcr();useSessionStore.getState().clearDocument();
  try{
   const result=source(),job={...createQueuedOcrJob({id:'ir-progress',documentFingerprint:result.documentFingerprint,engineId:'tesseract-js',profileId:'clean-scan',pageIndexes:[0]}),status:'running' as const};
   const preflight={documentFingerprint:result.documentFingerprint,pageDecisions:[],queuedPageIndexes:[0],skippedPageIndexes:[],diagnostics:[]};
   const initial={job,partialResult:result,preflight};
   useOcrStore.getState().applyOcrJobSnapshot(initial);
   const before=useOcrStore.getState();
   useOcrStore.getState().applyOcrJobSnapshot({...initial,progressOnly:true,job:{...job,progress:{totalPages:1,completedPages:1,failedPages:0}}});
   const after=useOcrStore.getState();
   expect(after.correctedResult).toBe(before.correctedResult);expect(after.searchIndex).toBe(before.searchIndex);
   expect(after.jobs[0].progress?.completedPages).toBe(1);
   useOcrStore.getState().applyOcrJobSnapshot({...initial,partialResult:{...result,pages:[page([table('new',0,0,[['TAG','VALUE'],['P01','99']])])]}});
   expect(useOcrStore.getState().correctedResult).not.toBe(before.correctedResult);
  }finally{useOcrStore.getState().clearOcr();useSessionStore.getState().clearDocument();}
 });
});
