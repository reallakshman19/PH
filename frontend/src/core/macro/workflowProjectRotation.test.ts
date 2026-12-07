// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {createOcrProjectPayload} from '@/core/ocr/ocrProjectCodec';
import {rotateWorkflowProject} from './workflowProjectRotation';
describe('workflow rotation dependencies',()=>{
  it('preserves native PDF coordinates and rotates the OCR viewport instead',()=>{
    const bbox={x:10,y:20,width:30,height:12};
    const payload=createOcrProjectPayload({documentFingerprint:'doc',result:{documentFingerprint:'doc',engineId:'tesseract-js',profileId:'clean',createdAt:'2026-01-01',diagnostics:[],pages:[{pageNumber:1,pageIndex:0,status:'complete',width:300,height:400,geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,400],blocks:[],words:[{id:'w',pageIndex:0,text:'TAG',normalizedText:'tag',confidence:1,bbox}]}]}});
    const project={fingerprint:'doc',ocrProject:payload};
    const next=rotateWorkflowProject(project,[{pageIndex:0,angle:90,width:300,height:400}]);
    expect(next.ocrProject?.result?.pages[0].words?.[0].bbox).toEqual(bbox);
    expect(next.ocrProject?.result?.pages[0].viewportTransform).toEqual([0,1,1,0,0,0]);
    expect(payload.result?.pages[0].viewportTransform).toEqual([1,0,0,-1,0,400]);
  });
});
