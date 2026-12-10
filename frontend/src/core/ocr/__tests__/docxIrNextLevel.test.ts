import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {importOcrTable} from '../ocrTableImport';
import {corroboratedColumnEdges,nearestColumnEdge} from '../ocrTableColumnConsensus';
import {mergeMixedOcrPage} from '../ocrMixedPageResult';
import {tesseractDataToOcrPageResult} from '../engines/tesseractJsEngine';
import {classifyOcrPageCoverageOutcome} from '../ocrCoverage';
import {sourceUnrepresentedText} from '../ocrPageSourceIndex';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {exportWriterDocx} from '../../writer-v2/export/writerDocxExporter';
import type {OcrDocumentResult,OcrPageResult,OcrTableBlock} from '../types';
const rect=(x:number,y:number,width=50,height=20)=>({x,y,width,height});
const page=(blocks:OcrPageResult['blocks']):OcrPageResult=>({pageNumber:1,pageIndex:0,status:'success',geometryProvenance:'pdf-user-space-v2',blocks});
const doc=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'ir-independent-source',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',pages,diagnostics:[]});
const xml=async(elements:ReturnType<typeof convertOcrDocumentToWriterElements>['elements'])=>(await JSZip.loadAsync((await exportWriterDocx({elements})).bytes)).file('word/document.xml')!.async('string');
describe('IR next-level source ownership and publication',()=>{
 it('C1 retains identical unowned reading at a distinct physical position, but not duplicate same-placement reading',()=>{
  const p=page([{id:'known',type:'paragraph',text:'12.50',rect:rect(0,80)}]);
  p.words=[{id:'near',pageIndex:0,text:'12.50',normalizedText:'12.50',bbox:rect(0,80),confidence:1},{id:'far',pageIndex:0,text:'12.50',normalizedText:'12.50',bbox:rect(0,20),confidence:1}];
  expect(sourceUnrepresentedText(p)).toEqual(['12.50']);
 });
 it('C2 preserves two measured sparse anchors when one cell has a contradictory measurement',()=>{
  const table:OcrTableBlock={id:'grid',type:'table',rect:rect(0,0,150,60),rows:[
   {id:'h',cells:['TAG','PRESSURE','TEMP'].map((text,i)=>({id:'h'+i,text,confidence:1,bbox:rect(i*50,40)}))},
   {id:'a',cells:['A','12.5','200'].map((text,i)=>({id:'a'+i,text,confidence:1,bbox:rect(i*50,20)}))},
   {id:'b',cells:[{id:'b0',text:'B',confidence:1,bbox:rect(0,0)},{id:'bad',text:'UNRESOLVED',confidence:1,bbox:rect(62,0,8)},{id:'b2',text:'-40',confidence:1,bbox:rect(100,0)}]},
  ]};
  const before=JSON.stringify(table),out=importOcrTable(table);
  expect(out.data.columns).toHaveLength(3);
  expect(out.data.rows[2].cells.map(c=>c.text)).toEqual(['B','','-40']);
  expect(out.data.rows[3].cells[0].text).toBe('UNRESOLVED');
  expect(out.sources.get('b2')?.id).toBe('b2');
  expect(out.warnings.join(' ')).toContain('corroborated column anchors');
  expect(JSON.stringify(table)).toBe(before);
 });
 it('G1 conflicting complete row witnesses do not elect an arbitrary topology',()=>{
  const cells=[0,1,2,3].flatMap(row=>[0,1,2].map(i=>({row,x:i*(row<2?50:60),width:row<2?50:60,span:1})));
  expect(corroboratedColumnEdges(cells,.5)).toBeUndefined();
 });
 it('C3 verified linear math survives serialized Writer elements and actual editable Word export',async()=>{
  const source=doc([page([{id:'math',type:'equation',latex:'F = m × a',latexVerified:true,rect:rect(0,20)}])]);
  const elements=convertOcrDocumentToWriterElements(source).elements;
  expect(elements[0].sourceEquationText).toBe('F = m × a');
  const reloaded=JSON.parse(JSON.stringify(elements)) as typeof elements;
  const body=await xml(reloaded);expect(body).toContain('<m:oMath>');expect(body).toContain('F = m × a');
 });
 it('G2 edited equation never reinstates a stale mathematical reading',async()=>{
  const source=doc([page([{id:'math',type:'equation',latex:'F = m × a',latexVerified:true,rect:rect(0,20)}])]);
  const [element]=convertOcrDocumentToWriterElements(source).elements;
  const body=await xml([{...element,plainText:'F = 99',editorStateJson:undefined}]);
  expect(body).toContain('F = 99');expect(body).not.toContain('F = m × a');expect(body).not.toContain('<m:oMath>');
 });
});

describe('verified graphics-only image supplements',()=>{
 const native=():OcrPageResult=>({...page([{id:'caption',type:'caption',text:'Figure 1. Unit diagram',rect:rect(0,20)}]),pageType:'mixed',
   sourceImageRegions:[rect(0,50,160,80)],diagnostics:[{level:'info',code:'OCR_MIXED_IMAGE_REGIONS',message:'measured mask'}]});
 function reading(source:OcrPageResult,text=''){
  return tesseractDataToOcrPageResult({page:{pageIndex:0,width:300,height:400,imageBytes:new Uint8Array(),nativePageResult:source,pixelToPdfTransform:[1,0,0,-1,0,400]},language:'eng',data:{text,words:[],lines:[],blocks:[]}});
 }
 it('completes a measured graphics-only recognition attempt with advisory and original caption',()=>{
  const p=native(),r=reading(p);
  expect(r.status).toBe('success');expect(r.diagnostics?.map(d=>d.code)).toContain('OCR_MIXED_IMAGE_NO_TEXT');
  const merged=mergeMixedOcrPage(p,r);
  expect(merged.status).toBe('success');expect(merged.blocks[0].text).toBe('Figure 1. Unit diagram');
  expect(classifyOcrPageCoverageOutcome({pageIndex:0,page:merged}).status).toBe('completed');
 });
 it('does not turn unmasked or failed empty recognition into completion',()=>{
  const p=native(),unmasked={...p,diagnostics:[]};
  const r=reading(unmasked);expect(r.status).toBe('partial');
  expect(mergeMixedOcrPage(unmasked,r).status).toBe('partial');
  expect(mergeMixedOcrPage(p,{...reading(p),status:'failed'}).status).toBe('partial');
 });
 it('retains unreadable-position text as partial instead of claiming an empty supplement',()=>{
  const p=native(),r=reading(p,'UNLOCATED TAG');
  expect(r.status).toBe('partial');expect(r.unlocatedText).toContain('UNLOCATED TAG');
  expect(mergeMixedOcrPage(p,r).status).toBe('partial');
 });
});

describe('column consensus determinism and indexed edge lookup',()=>{
 it('rejects a competing plurality and produces identical result for reordered complete witnesses',()=>{
  const witnesses=[50,50,50,60,60,70].flatMap((width,row)=>[0,1,2].map(i=>({row,x:i*width,width,span:1})));
  expect(corroboratedColumnEdges(witnesses,.5)).toBeUndefined();
  const majority=witnesses.slice(0,15);expect(corroboratedColumnEdges(majority,.5)).toEqual([0,50,100,150]);
  expect(corroboratedColumnEdges(majority.slice().reverse(),.5)).toEqual([0,50,100,150]);
 });
 it('matches exhaustive nearest-edge search for 10001 measured coordinates',()=>{
  const edges=Array.from({length:301},(_,i)=>i*i*.03+i);
  for(let i=0;i<=10000;i++){const x=(i/10000)*edges[300];expect(nearestColumnEdge(edges,x)).toBe(edges.reduce((best,v,index)=>Math.abs(v-x)<Math.abs(edges[best]-x)?index:best,0));}
 });
});
