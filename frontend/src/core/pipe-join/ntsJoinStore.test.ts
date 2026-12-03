import { afterEach, expect, it } from 'vitest';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import type { PdfAnnotation } from '@/core/annotations/types';
import { joinKey } from './ntsJoin';
import {
  applyNtsJoinPreview, captureNtsJoinPreview, captureNtsJoins, ntsJoinsNeedSourceRevision,
  restoreNtsJoins, undoNtsJoinBatch, useNtsJoinStore,
} from './ntsJoinStore';

const before = {
  panel: useCanvasPresentation.getState(),
  annotations: useAnnotationStore.getState(),
  session: useSessionStore.getState(),
  joins: useNtsJoinStore.getState(),
};
afterEach(() => {
  useCanvasPresentation.setState(before.panel, true);
  useAnnotationStore.setState(before.annotations, true);
  useSessionStore.setState(before.session, true);
  useNtsJoinStore.setState(before.joins, true);
});

it('rejects stale selection and annotation data and can undo one review batch without editing source pipe geometry', () => {
  const bytes = new Uint8Array([1, 2, 3]);
  useSessionStore.setState({ workingBytes: bytes, viewState: { ...before.session.viewState, currentPage: 1 } });
  restoreNtsJoins();
  const make = (id: string, a: number, b: number): PdfAnnotation => (
    { id, type:'perimeter-takeoff', pageNumber:1, rect:{x:a,y:0,width:b-a,height:1}, createdAt:0, updatedAt:0,
      data:{points:[a,0,b,0],coordinateSpace:'page',isPipeRun:true,branchName:'NTS-A',boreMm:100} }
  );
  const annotations = [make('start',1,40), make('end',52,80)];
  useAnnotationStore.setState({ annotations });
  useCanvasPresentation.setState({ view:'piping', visible:true, sourceIds:null });
  const initial = captureNtsJoinPreview(6);
  const key = joinKey(initial.result.candidates[0]);
  useCanvasPresentation.setState({ sourceIds:['start'] });
  expect(() => applyNtsJoinPreview(initial, new Set([key]))).toThrow('changed');
  useCanvasPresentation.setState({ sourceIds:null });
  useAnnotationStore.setState({ annotations: [...annotations] });
  expect(() => applyNtsJoinPreview(initial, new Set([key]))).toThrow('changed');
  const current = captureNtsJoinPreview(6);
  applyNtsJoinPreview(current, new Set([key, 'not-a-candidate']));
  expect(captureNtsJoins(bytes)).toBeUndefined();
  applyNtsJoinPreview(current, new Set([key]));
  expect(captureNtsJoins(bytes)).toHaveLength(1);
  expect(useAnnotationStore.getState().annotations).toBe(current.annotations);
  expect(useSessionStore.getState().workingBytes).toBe(bytes);
  const laterBytes = new Uint8Array([1, 2, 3]);
  useSessionStore.setState({ workingBytes: laterBytes });
  expect(ntsJoinsNeedSourceRevision(laterBytes)).toBe(true);
  expect(captureNtsJoins(laterBytes)).toBeUndefined();
  useSessionStore.setState({ workingBytes: bytes });
  undoNtsJoinBatch();
  expect(captureNtsJoins(bytes)).toBeUndefined();
});
