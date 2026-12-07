// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {createOcrProjectPayload} from '@/core/ocr/ocrProjectCodec';
import type {OcrPageResult} from '@/core/ocr/types';
import {mergeWorkflowProjects,remapWorkflowProject} from './workflowProjectDependencies';

const bbox={x:10,y:20,width:40,height:10};
function payload(fingerprint:string,pageIndex:number){
  const page:OcrPageResult={pageNumber:pageIndex+1,pageIndex,status:'complete',width:300,height:400,geometryProvenance:'pdf-user-space-v2',
    words:[{id:'word',pageIndex,text:'TAG',normalizedText:'tag',confidence:0.99,bbox,lineId:'line',blockId:'block'}],
    lines:[{id:'line',pageIndex,text:'TAG',confidence:0.99,bbox,wordIds:['word'],blockId:'block'}],
    blocks:[{id:'block',type:'table',rect:bbox,wordIds:['word'],lineIds:['line'],rows:[{id:'row',cells:[{id:'cell',text:'TAG',confidence:0.99,bbox}]}]}]};
  return createOcrProjectPayload({documentFingerprint:fingerprint,result:{documentFingerprint:fingerprint,createdAt:'2026-01-01',engineId:'tesseract-js',profileId:'clean-text',pages:[page],diagnostics:[]},
    corrections:[{id:'fix',documentFingerprint:fingerprint,pageIndex,targetId:'word',targetType:'word',originalText:'TAG',correctedText:'TAG-01',bbox,createdAt:'2026-01-01',updatedAt:'2026-01-01'}],
    regions:[{id:'region',documentFingerprint:fingerprint,pageIndex,bbox,mode:'table',createdAt:'2026-01-01',updatedAt:'2026-01-01'}]});
}
describe('workflow OCR namespace transfer',()=>{
  it('merges colliding source IDs without losing reference closure',()=>{
    const merged=mergeWorkflowProjects({fingerprint:'host',ocrProject:payload('host',0)},{fingerprint:'donor',ocrProject:payload('donor',2)})!;
    const ocr=merged.ocrProject!;
    expect(ocr.result?.pages.map(page=>page.pageNumber)).toEqual([1,3]);
    const first=ocr.result!.pages[0],second=ocr.result!.pages[1];
    expect(second.words![0].id).not.toBe(first.words![0].id);
    expect(second.words![0].lineId).toBe(second.lines![0].id);
    expect(second.lines![0].wordIds).toEqual([second.words![0].id]);
    expect(second.blocks[0].wordIds).toEqual([second.words![0].id]);
    expect(second.blocks[0].rows![0].cells[0].id).not.toBe(first.blocks[0].rows![0].cells[0].id);
    expect(ocr.corrections[1].targetId).toBe(second.words![0].id);
    expect(ocr.corrections[1].documentFingerprint).toBe('host');
    expect(ocr.regions[0].id).not.toBe(ocr.regions[1].id);
    const moved=remapWorkflowProject(merged,index=>index===2?0:undefined)!;
    expect(moved.ocrProject?.result?.pages[0].words?.[0].id).toBe(second.words![0].id);
    expect(moved.ocrProject?.corrections[0].pageIndex).toBe(0);
  });
  it('preserves destination data when an incoming owner overlaps',()=>{
    const result=mergeWorkflowProjects({fingerprint:'host',ocrProject:payload('host',0)},{fingerprint:'donor',ocrProject:payload('donor',0)})!;
    expect(result.ocrProject?.result?.pages).toHaveLength(1);
    expect(result.ocrProject?.corrections).toHaveLength(1);
    expect(result.warnings?.join(' ')).toMatch(/Overlapping OCR/);
  });
});
