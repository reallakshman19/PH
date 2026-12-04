import { describe, expect, it, beforeEach } from 'vitest';
import { useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { useAnnotationStore } from '@/core/annotations/store';
import type { PdfAnnotation } from '@/core/annotations/types';
import { addEngineeringObjects, captureEngineeringData, editEngineeringObjects, restoreEngineeringProject,
  undoEngineeringBatch, engineeringDataStale, hasEngineeringProjectChanges, noteEngineeringProjectZipHandoff, useEngineeringStore, setEngineeringCalibration, saveSourceRegion, saveSourceRegionCalibration } from './store';
import { parseEngineeringProject, selectLegacyEngineeringCandidates } from './projectCodec';

const bytes = new Uint8Array([30,80]);
const input:PdfAnnotation={id:'from-pdf',type:'perimeter-takeoff', pageNumber:1,rect:{x:0,y:0,width:60,height:30},
  createdAt:1,updatedAt:1,data:{points:[10,10,50,10],coordinateSpace:'page',isPipeRun:true,branchName:'L-01'}};
const hash='sha256:'+'a'.repeat(64);

describe('isolated engineering data',()=>{
  beforeEach(()=>{
    useSessionStore.setState({workingBytes:bytes,originalBytes:bytes,pageCount:2,pageGraph:null,documentKey:'eng-test'});
    useAnnotationStore.getState().setAnnotations([input]);
    restoreEngineeringProject();
  });

  it('ports and patches all-or-nothing; Undo affects only its own batches',()=>{
    const owner=captureDocumentMutationOwner(), pdf=useAnnotationStore.getState().annotations;
    const [entry]=addEngineeringObjects(owner,[input],'vector');
    expect(entry.id).not.toBe(input.id);
    expect(useAnnotationStore.getState().annotations).toBe(pdf);
    expect(()=>editEngineeringObjects(owner,[{id:entry.id,patch:{data:{branchName:'B'}}},{id:input.id,patch:{data:{branchName:'B'}}}])).toThrow(/read-only/);
    expect(captureEngineeringData(bytes)?.objects[0].data.branchName).toBe('L-01');
    editEngineeringObjects(owner,[{id:entry.id,patch:{data:{branchName:'B',nodeElevations:{100:12.345}}}}]);
    expect(captureEngineeringData(bytes)?.objects[0].data.nodeElevations).toEqual({100:12.345});
    undoEngineeringBatch();
    expect(captureEngineeringData(bytes)?.objects[0].data.branchName).toBe('L-01');
    undoEngineeringBatch();
    expect(captureEngineeringData(bytes)).toBeUndefined();
    expect(useAnnotationStore.getState().annotations).toBe(pdf);
  });

  it('tracks the exact handed-off engineering snapshot and warns on later edits or removal',()=>{
    const owner=captureDocumentMutationOwner();
    const changed=()=>hasEngineeringProjectChanges(useEngineeringStore.getState(),owner.generation);
    const [entry]=addEngineeringObjects(owner,[input],'vector');
    expect(changed()).toBe(true);
    const packed=captureEngineeringData(bytes);
    editEngineeringObjects(owner,[{id:entry.id,patch:{data:{branchName:'NEW'}}}]);
    noteEngineeringProjectZipHandoff(owner.generation,bytes,packed);
    expect(changed()).toBe(true);
    undoEngineeringBatch();
    expect(changed()).toBe(false);
    undoEngineeringBatch();
    expect(captureEngineeringData(bytes)).toBeUndefined();
    expect(changed()).toBe(true);
    noteEngineeringProjectZipHandoff(owner.generation,bytes,undefined);
    expect(changed()).toBe(false);
  });

  it('never carries geometry across changed PDF bytes or accepts a delayed port',()=>{
    const owner=captureDocumentMutationOwner();
    addEngineeringObjects(owner,[input],'trace');
    const changed=new Uint8Array([30,81]);
    useSessionStore.setState({workingBytes:changed});
    expect(captureEngineeringData(changed)).toBeUndefined();
    expect(engineeringDataStale(changed)).toBe(true);
    expect(()=>addEngineeringObjects(owner,[input],'vector')).toThrow(/PDF changed/);
    expect(()=>addEngineeringObjects(captureDocumentMutationOwner(),[input],'vector')).toThrow(/earlier PDF revision/);
  });

  it('copies only identified older app ports by explicit request, never deleting the PDF annotation',()=>{
    const appPort={...input,data:{...input.data,importedFromPdfVector:true}};
    const native={...appPort,id:'native',data:{...appPort.data,nativeSourceRef:'6R'}};
    const manual={...input,id:'manual'};
    useAnnotationStore.getState().setAnnotations([appPort,native,manual]);
    const before=useAnnotationStore.getState().annotations;
    expect(selectLegacyEngineeringCandidates(before)).toEqual([before[0]]);
    const copied=addEngineeringObjects(captureDocumentMutationOwner(),selectLegacyEngineeringCandidates(before),'legacy-copy');
    expect(copied.map(item=>[item.origin,item.data.points])).toEqual([['legacy-copy',appPort.data.points]]);
    expect(useAnnotationStore.getState().annotations).toBe(before);
  });


  it('invalidates witnesses after changing the region and refuses a delayed calibration save',()=>{
    const owner=captureDocumentMutationOwner();
    const region=saveSourceRegion(owner,{id:'region-12345678-1234-1234-1234-123456789abc',pageNumber:1,
      name:'plan',view:'plan',scale:'scaled',lines:'unknown',rect:{x:0,y:0,width:300,height:200}});
    const witnesses=[
      {span:[{x:20,y:20},{x:220,y:20}],printedMm:1000},
      {span:[{x:40,y:80},{x:40,y:180}],printedMm:500},
    ] as const;
    const calibrated=saveSourceRegionCalibration(owner,region,witnesses);
    const renamed=saveSourceRegion(owner,{...calibrated,name:'Renamed'});
    expect(renamed.calibration).toEqual(witnesses);
    const moved=saveSourceRegion(owner,{...renamed,rect:{...renamed.rect,x:1}});
    expect(moved.calibration).toBeUndefined();
    expect(captureEngineeringData(bytes)?.regions?.[0]).toEqual(moved);
    expect(()=>saveSourceRegionCalibration(owner,calibrated,witnesses)).toThrow(/changed/);
    const nextBytes=new Uint8Array([10,11]);
    useSessionStore.setState({workingBytes:nextBytes});
    expect(()=>saveSourceRegionCalibration(owner,moved,witnesses)).toThrow(/PDF changed/);
    expect(captureEngineeringData(nextBytes)).toBeUndefined();
  });

  it('stores calibration separately and admits only source-bound, bounded project entries',()=>{
    const owner=captureDocumentMutationOwner();
    const [saved]=addEngineeringObjects(owner,[{...input,data:{...input.data,nativeSourceRef:'12R',nativeAppearanceRef:'x'}}],'vector');
    setEngineeringCalibration(owner,1,{scaleRatio:40,unit:'mm',precision:2},'page');
    expect(useAnnotationStore.getState().pageCalibrations[1]).toBeUndefined();
    const project={version:1,sourcePdfSha256:hash,...captureEngineeringData(bytes)};
    const decoded=parseEngineeringProject(project,hash);
    expect(decoded.calibrations[1]).toEqual({scaleRatio:40,unit:'mm',precision:2});
    expect(decoded.objects[0].data.nativeSourceRef).toBeUndefined();
    expect(()=>parseEngineeringProject(project,'sha256:'+'b'.repeat(64))).toThrow(/match/);
    expect(()=>parseEngineeringProject({...project,objects:[saved,saved]},hash)).toThrow();
    expect(()=>parseEngineeringProject({...project,objects:[{...saved,data:{points:[0,0,Infinity,0]}}]},hash)).toThrow();
  });
});
