import {describe,it,expect} from 'vitest';
import {canReuseFullWordSource} from '../pdfToWordRequest';
import type {OcrDocumentResult} from '../types';
function result():OcrDocumentResult{
 return {documentFingerprint:'source',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',pages:[0,1].map(i=>({pageIndex:i,pageNumber:i+1,status:'success',width:600,height:700,blocks:[]})),diagnostics:[],
 coverage:{schemaVersion:1,documentFingerprint:'source',revisionId:'rev',scope:'all',requestedPageIndexes:[0,1],verified:true,terminalState:'completed',
 outcomes:[0,1].map(i=>({pageIndex:i,pageNumber:i+1,status:'completed',sourceKind:'native-text',usableOutput:true,attempts:1})),
 counts:{requested:2,completed:2,blank:0,failed:0,timedOut:0,cancelled:0,pending:0,incomplete:0,usable:2}}};
}
describe('PDF to Word reuse authority',()=>{
 it('reuses complete exact source coverage without touching source',()=>{
  const source=result(),before=JSON.stringify(source);
  expect(canReuseFullWordSource(source,'source','rev',2)).toBe(true);
  expect(JSON.stringify(source)).toBe(before);
 });
 it('rejects source, revision and physical page count change',()=>{
  const source=result();
  expect(canReuseFullWordSource(source,'foreign','rev',2)).toBe(false);
  expect(canReuseFullWordSource(source,'source','other',2)).toBe(false);
  expect(canReuseFullWordSource(source,'source','rev',3)).toBe(false);
 });
 it('rejects partial, running, cancelled and unverified or legacy evidence',()=>{
  for(const terminalState of ['partial','running','cancelled','failed'] as const){
   const source=result();source.coverage!.terminalState=terminalState;expect(canReuseFullWordSource(source,'source','rev',2)).toBe(false);
  }
  const source=result();source.coverage!.verified=false;expect(canReuseFullWordSource(source,'source','rev',2)).toBe(false);
  delete source.coverage;expect(canReuseFullWordSource(source,'source','rev',2)).toBe(false);
 });
 it('rejects repeated, missing and foreign physical pages',()=>{
  const source=result();source.coverage!.outcomes[1].pageIndex=0;
  expect(canReuseFullWordSource(source,'source','rev',2)).toBe(false);
  const repeated=result();repeated.pages.push(repeated.pages[0]);expect(canReuseFullWordSource(repeated,'source','rev',2)).toBe(false);
  const missing=result();missing.pages.pop();expect(canReuseFullWordSource(missing,'source','rev',2)).toBe(false);
  const foreign=result();foreign.pages[1].pageIndex=9;expect(canReuseFullWordSource(foreign,'source','rev',2)).toBe(false);
 });
 it('accepts verified blank pages as actual physical pages',()=>{
  const source=result();source.coverage!.outcomes[1].status='blank';
  expect(canReuseFullWordSource(source,'source','rev',2)).toBe(true);
 });
});
