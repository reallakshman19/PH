import { afterEach, expect, it } from 'vitest';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { addEngineeringObjects, editEngineeringObjects, captureEngineeringData, restoreEngineeringProject, undoEngineeringBatch, useEngineeringStore } from '@/core/engineering-workspace/store';
import type { PdfAnnotation } from '@/core/annotations/types';
import { joinKey } from './ntsJoin';
import {
  applyNtsJoinPreview, captureNtsJoinPreview, captureNtsJoins, ntsJoinsNeedGeometryRevision, ntsJoinsNeedSourceRevision,
  restoreNtsJoins, undoNtsJoinBatch, useNtsJoinStore,
} from './ntsJoinStore';

const before = {
  panel: useCanvasPresentation.getState(), annotations: useAnnotationStore.getState(),
  session: useSessionStore.getState(), joins: useNtsJoinStore.getState(), engineering: useEngineeringStore.getState(),
};
afterEach(() => {
  useCanvasPresentation.setState(before.panel, true);
  useAnnotationStore.setState(before.annotations, true);
  useSessionStore.setState(before.session, true);
  useNtsJoinStore.setState(before.joins, true);
  useEngineeringStore.setState(before.engineering,true);
});

const make = (id:string,a:number,b:number):PdfAnnotation => ({
  id,type:'perimeter-takeoff',pageNumber:1,rect:{x:a,y:0,width:b-a,height:1},createdAt:0,updatedAt:0,
  data:{points:[a,0,b,0],coordinateSpace:'page',isPipeRun:true,branchName:'NTS-A',boreMm:100}
});
function setup() {
  const bytes=new Uint8Array([1,2,3]);
  useSessionStore.setState({workingBytes:bytes,pageCount:1,pageGraph:null,viewState:{...before.session.viewState,currentPage:1}});
  restoreEngineeringProject();
  restoreNtsJoins();
  const pdfAnnotations=[make('source-a',1,40),make('source-b',52,80)];
  useAnnotationStore.setState({annotations:pdfAnnotations});
  useCanvasPresentation.setState({view:'piping',visible:true,sourceIds:null});
  return {bytes,pdfAnnotations,owner:captureDocumentMutationOwner()};
}

it('uses Canvas-only geometry and rejects stale scope or an intervening Canvas edit',()=>{
  const {bytes,pdfAnnotations,owner}=setup();
  expect(()=>captureNtsJoinPreview(6)).toThrow('Port or trace');
  const items=addEngineeringObjects(owner,pdfAnnotations,'vector');
  const initial=captureNtsJoinPreview(6), key=joinKey(initial.result.candidates[0]);
  expect(initial.annotations.map(a=>a.id)).toEqual(items.map(a=>a.id));
  useCanvasPresentation.setState({sourceIds:[items[0].id]});
  expect(()=>applyNtsJoinPreview(initial,new Set([key]))).toThrow('changed');
  useCanvasPresentation.setState({sourceIds:null});
  editEngineeringObjects(owner,[{id:items[0].id,patch:{data:{boreMm:90}}}]);
  expect(()=>applyNtsJoinPreview(initial,new Set([key]))).toThrow('changed');
  expect(captureNtsJoinPreview(6).result.candidates[0].reason).toBe('line or bore differs');
  undoEngineeringBatch();
  const current=captureNtsJoinPreview(6);
  const sameGeometry=captureEngineeringData(bytes)?.objects;
  applyNtsJoinPreview(current,new Set([key,'not-a-candidate']));
  expect(captureNtsJoins(bytes)).toBeUndefined();
  applyNtsJoinPreview(current,new Set([key]));
  expect(captureNtsJoins(bytes)?.map(j=>j.geometryBasis)).toEqual(['canvas-mto']);
  expect(useAnnotationStore.getState().annotations).toBe(pdfAnnotations);
  expect(captureEngineeringData(bytes)?.objects).toBe(sameGeometry);
  undoNtsJoinBatch();
  expect(captureNtsJoins(bytes)).toBeUndefined();
  expect(captureEngineeringData(bytes)?.objects).toBe(sameGeometry);
});

it('withholds applied Canvas joins after geometry change and after PDF replacement',()=>{
  const {bytes,pdfAnnotations,owner}=setup();
  const items=addEngineeringObjects(owner,pdfAnnotations,'vector');
  const preview=captureNtsJoinPreview(6);
  applyNtsJoinPreview(preview,new Set([joinKey(preview.result.candidates[0])]));
  editEngineeringObjects(owner,[{id:items[0].id,patch:{data:{points:[1,0,39,0]}}}]);
  expect(ntsJoinsNeedGeometryRevision(bytes)).toBe(true);
  expect(captureNtsJoins(bytes)).toBeUndefined();
  undoEngineeringBatch();
  expect(captureNtsJoins(bytes)).toHaveLength(1);
  const replacement=new Uint8Array(bytes);
  useSessionStore.setState({workingBytes:replacement});
  expect(ntsJoinsNeedSourceRevision(replacement)).toBe(true);
  expect(captureNtsJoins(replacement)).toBeUndefined();
});
