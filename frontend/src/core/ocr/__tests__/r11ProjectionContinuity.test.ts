import {describe,it,expect} from 'vitest';
import type {OcrDocumentResult,OcrPageResult,OcrAnyBlock} from '../types';
import {transformOcrPageResult} from '../ocrPageAnchor';
import {bindNativeReadingReferences,listNativeReadingReviewTargets,type NativeStoredReadingReference} from '../nativeStoredReadingRefs';
import {inferRunningFurniture} from '../layout/runningFurniture';
import {sourceDocxPageSetup} from '../export/ocrDocxPageSetup';
import {createOcrDocxReceipt} from '../export/ocrDocxReceipt';
import {isSourceLeaderEntry,reflowSourceParagraph} from '../nativeOcrTextRuns';
const rect={x:20,y:760,width:120,height:10};
const ref:NativeStoredReadingReference={sourcePageIndex:0,blockId:'grid',cellId:'cell',ownerRect:rect,sourceRunIds:['run'],suppressedRunIds:['run'],runRects:[{runId:'run',bbox:rect}]};
const makePage=(i:number,blocks:OcrAnyBlock[]=[]):OcrPageResult=>({pageIndex:i,pageNumber:i+1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,800],width:600,height:800,blocks});
const document=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'source',createdAt:'2026-12-11T00:00:00Z',engineId:'native',profileId:'native',diagnostics:[],pages});
const header=(id:string,x=20):OcrAnyBlock=>({id,type:'paragraph',source:'native-pdf',text:'Repeated header',rect:{...rect,x}});
describe('R11 source-to-Word projection continuity',()=>{
 it('CF1 source review admits exact physical references but not foreign or competing pages',()=>{
  const p={...makePage(0),nativeStoredReadingReferences:[ref,{...ref,sourcePageIndex:1}]};
  expect(listNativeReadingReviewTargets(document([p]))).toHaveLength(1);
  expect(listNativeReadingReviewTargets(document([p,p]))).toHaveLength(0);
 });
 it('CF1b PageGraph binding survives reorder and never redirects foreign references',()=>{
  const p={...makePage(0),nativeStoredReadingReferences:[ref,{...ref,sourcePageId:'foreign' as OcrPageResult['pageId']}]};
  const pageId='physical-owner' as NonNullable<OcrPageResult['pageId']>;
  const bound=transformOcrPageResult(p,pageId,0,0);
  const moved=transformOcrPageResult(bound,pageId,7,90);
  const review=listNativeReadingReviewTargets(document([moved]));
  expect(review).toHaveLength(1);expect(review[0].pageIndex).toBe(7);
  expect(review[0].ref.sourcePageIndex).toBe(0);expect(review[0].ref.ownerRect).toEqual(rect);
  expect(bindNativeReadingReferences({...p,pageIndex:2},pageId)?.[0].sourcePageId).toBeUndefined();
 });
 it('CF2 repeated furniture coalesces same-place copies and retains distant repeated content',()=>{
  const pages=[makePage(0,[header('a'),header('copy',21)]),makePage(1,[header('b')]),makePage(2,[header('c')])];
  const groups=inferRunningFurniture(pages);
  expect(groups.get(pages[0])?.duplicateIds).toEqual(new Set(['copy']));
  expect(groups.get(pages[0])?.ids).toEqual(new Set(['a','copy']));
  const distant=[makePage(0,[header('a'),header('other',400)]),...pages.slice(1)];
  expect(inferRunningFurniture(distant).get(distant[0])).toBeUndefined();
 });
 it('CF3 only actual verified source image markers establish physical margins',()=>{
  const image={x:8,y:770,width:30,height:20};
  const marker:OcrAnyBlock={id:'crop',type:'figure',source:'native-image-placement',rect:image};
  const p={...makePage(0,[marker]),sourceImageRegions:[image]};
  expect(sourceDocxPageSetup(p)).toMatchObject({marginLeft:8,marginTop:10});
  expect(sourceDocxPageSetup({...p,sourceImageRegions:[]})?.marginLeft).toBe(72);
 });
 it('CF4 source leader entries remain distinct while ordinary prose can reflow',()=>{
  const text='1. Scope ........ 6\n2. Design ........ 7';
  const b:OcrAnyBlock={id:'toc',type:'paragraph',source:'native-pdf',rect,text,lineIds:['a','b'],nativeTextRuns:[{text}]};
  expect(isSourceLeaderEntry(text.split('\n')[0])).toBe(true);
  expect(isSourceLeaderEntry('Engineering 3.14')).toBe(false);
  expect(reflowSourceParagraph(b).text).toBe(text);
  const normal='An engineering paragraph\ncontinues on another line.';
  expect(reflowSourceParagraph({...b,text:normal,nativeTextRuns:[{text:normal}]}).text).toBe(normal.replace('\n',' '));
 });
 it('CF5 receipt hashes exact bytes and contains no literal content',async()=>{
  const result=document([{...makePage(0,[{id:'private',type:'paragraph',rect,text:'PRIVATE TEST LITERAL'}]),nativeStoredReadingReferences:[ref]}]);
  const bytes=new Uint8Array([1,2,3]);
  const receipt=await createOcrDocxReceipt({result,source:{pdfBytes:bytes,preserveSourcePageGeometry:true},output:{bytes,sourcePageCount:1,fatal:false,warnings:['PRIVATE TEST LITERAL'],diagnostics:[]},partial:false});
  expect(receipt.outputSha256).toBe('039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81');
  expect(receipt.loadedSourceSha256).toBe(receipt.outputSha256);
  expect(receipt.settings.layout).toBe('source-geometry');
  expect(JSON.stringify(receipt)).not.toContain('PRIVATE TEST LITERAL');
 });
 it('GF1 sparse pages and unknown source are not asserted as verified source bytes',async()=>{
  const receipt=await createOcrDocxReceipt({result:document([makePage(3)]),source:{sourceFingerprintMismatch:true,pdfBytes:new Uint8Array([1])},output:{bytes:new Uint8Array([2]),sourcePageCount:1,fatal:true,warnings:[],diagnostics:[]},partial:false});
  expect(receipt.loadedSourceSha256).toBeNull();expect(receipt.partial).toBe(true);expect(receipt.pages[0].sourcePageIndex).toBe(3);
 });
 it('GF2 nonrecurring edge text remains body content; no changes to the source object',()=>{
  const p=makePage(0,[header('one')]);const before=JSON.stringify(p);
  expect(inferRunningFurniture([p]).size).toBe(0);expect(JSON.stringify(p)).toBe(before);
 });
});
