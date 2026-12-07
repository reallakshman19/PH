import * as annotationPersistence from './persistence';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnotationStore } from './store';
import { useSessionStore } from '../session/store';
import { useHistoryStore } from '../document-history/store';
import { applyUndo, applyRedo } from '../document-history/transactions';
import type { PdfAnnotation } from './types';
import { MemoryRevisionStore } from '@/adapters/revision-store/MemoryRevisionStore';
import {
  clearWorkingRevisionStoreRegistryForTests,
  registerWorkingRevisionStore,
} from '../revision-store/registry';

const baseAnnotation = (id: string, pageNumber: number, x: number, y: number): PdfAnnotation => ({
  id,
  type: 'textbox',
  pageNumber,
  rect: { x, y, width: 100, height: 40 },
  data: {},
  createdAt: 1,
  updatedAt: 1,
});

describe('annotation store', () => {
  beforeEach(() => {
    useAnnotationStore.setState({
      annotations: [],
      activeAnnotationId: null,
      selectedAnnotationIds: [],
      clipboard: [],
      hydratedDocumentKey: null,
      nativeIntegrity: { status: 'LOADING', documentKey: null },
      nativeDeletionTombstones: [],
    });
    useSessionStore.getState().clearDocument();
    useHistoryStore.getState().clear();
    clearWorkingRevisionStoreRegistryForTests();
  });


  it('rotates supported group members around one page pivot in one history transaction',async()=>{
    useSessionStore.getState().openDocument({documentKey:'group-geometry',fileName:'group.pdf',bytes:new Uint8Array([1]),pageCount:1});
    useAnnotationStore.setState({nativeIntegrity:{status:'COMPLETE',documentKey:'group-geometry'},hydratedDocumentKey:'group-geometry'});
    const store=useAnnotationStore.getState();
    const a:PdfAnnotation={...baseAnnotation('a',1,10,20),type:'shape-rect',rect:{x:10,y:20,width:20,height:10}};
    const b:PdfAnnotation={...baseAnnotation('b',1,50,20),type:'line',rect:{x:50,y:20,width:20,height:10},data:{points:[0,0,20,10],coordinateSpace:'rect-local'}};
    const locked:PdfAnnotation={...a,id:'locked',data:{locked:true}};
    store.setAnnotations([a,b,locked]);store.setSelection(['a','b','locked']);
    const before=useHistoryStore.getState().undoStack.length;
    const result=await store.transformSelection({kind:'rotate-clockwise'});
    expect(result.committed).toBe(true);
    expect(result.items.map(i=>i.status)).toEqual(['changed','changed','locked']);
    const items=useAnnotationStore.getState().annotations;
    expect(items[0].rect).toEqual({x:35,y:-5,width:10,height:20});
    expect(items[1].rect).toEqual({x:35,y:35,width:10,height:20});
    expect(items[2].rect).toEqual(locked.rect);
    expect(useHistoryStore.getState().undoStack.length).toBe(before+1);
  });

  it('reports one heterogeneous appearance transaction with changed, unchanged, locked and missing objects', async () => {
    useSessionStore.getState().openDocument({documentKey:'bulk-appearance',fileName:'bulk.pdf',bytes:new Uint8Array([1]),pageCount:1});
    useAnnotationStore.setState({nativeIntegrity:{status:'COMPLETE',documentKey:'bulk-appearance'},hydratedDocumentKey:'bulk-appearance'});
    const store = useAnnotationStore.getState();
    const a: PdfAnnotation = {...baseAnnotation('a',1,10,20),type:'shape-rect',data:{borderColor:'#123456'}};
    const b: PdfAnnotation = {...baseAnnotation('b',1,30,40),type:'line',data:{borderColor:'#abcdef',points:[0,0,50,20]}};
    const locked: PdfAnnotation = {...a,id:'locked',data:{...a.data,locked:true}};
    store.setAnnotations([a,b,locked]);
    const historyBefore = useHistoryStore.getState().undoStack.length;
    const result = await store.applyAppearanceBatch(['a','b','locked','missing'].map(id=>({id,patch:{borderColor:'#abcdef'}})));
    expect(result.committed).toBe(true);
    expect(Object.fromEntries(result.items.map(item=>[item.id,item.status]))).toEqual({
      a:'changed',b:'unchanged-or-unsupported',locked:'locked',missing:'missing',
    });
    expect(useAnnotationStore.getState().annotations.find(item=>item.id==='a')?.data.borderColor).toBe('#abcdef');
    expect(useAnnotationStore.getState().annotations.find(item=>item.id==='b')?.data.points).toEqual([0,0,50,20]);
    expect(useAnnotationStore.getState().annotations.find(item=>item.id==='locked')?.data.borderColor).toBe('#123456');
    expect(useHistoryStore.getState().undoStack.length).toBe(historyBefore+1);
  });

  it('records explicit, revision-matched native deletion commands rather than absence', () => {
    useSessionStore.getState().openDocument({
      documentKey: 'doc-integrity',
      fileName: 'integrity.pdf',
      bytes: new Uint8Array([1]),
      pageCount: 1,
      pageGraph: {
        pages: [{
          pageId: 'page-original', documentKey: 'doc-integrity',
          originalPageNumber: 1, currentIndex: 0,
          width: 400, height: 500, rotation: 0,
        }],
      },
    });
    useAnnotationStore.setState({
      nativeIntegrity: { status: 'COMPLETE', documentKey: 'doc-integrity' },
      hydratedDocumentKey: 'doc-integrity',
    });
    const source: PdfAnnotation = {
      ...baseAnnotation('native-source', 1, 10, 20),
      data: { nativeSourceRef: '10 0 R', text: 'Original' },
    };
    useAnnotationStore.getState().setAnnotations([source]);
    useAnnotationStore.getState().deleteAnnotation('native-source');
    const state = useAnnotationStore.getState();
    expect(state.annotations).toHaveLength(0);
    expect(state.nativeDeletionTombstones).toHaveLength(1);
    expect(state.nativeDeletionTombstones[0]).toMatchObject({
      sourceRevision: 'doc-integrity',
      sourceRef: '10 0 R',
      sourceName: 'native-source',
      pageId: 'page-original',
      pageNumber: 1,
      commandId: expect.any(String),
    });
    // A restored native source (Undo or recovery) revokes the old deletion.
    // Corrupting the local cache later must never reuse that command.
    state.setAnnotations([source]);
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
  });

  it('refuses a native delete when source import integrity is not complete', () => {
    useSessionStore.setState({ documentKey: 'unsafe' });
    useAnnotationStore.setState({
      annotations: [{
        ...baseAnnotation('unsafe-native', 1, 10, 20),
        data: { nativeSourceRef: '10 0 R' },
      }],
      nativeIntegrity: { status: 'INCOMPLETE', documentKey: 'unsafe' },
    });
    useAnnotationStore.getState().deleteAnnotation('unsafe-native');
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
  });

  it('records field-specific native edit provenance on user geometry/text changes', () => {
    useSessionStore.setState({ documentKey: 'doc-edit' });
    useAnnotationStore.getState().setAnnotations([{
      ...baseAnnotation('native-edited', 1, 10, 20),
      data: { nativeSourceRef: '21 0 R', text: 'Before' },
    }]);
    const source = useAnnotationStore.getState().annotations[0];
    useAnnotationStore.getState().updateAnnotation(source.id, {
      rect: { ...source.rect, x: 75 },
      data: { ...source.data, text: 'After' },
    });
    const updated = useAnnotationStore.getState().annotations[0];
    expect(updated.data.nativeEditProvenance).toMatchObject({
      sourceRevision: 'doc-edit',
      sourceRef: '21 0 R',
      fields: expect.arrayContaining(['rect', 'text']),
      commandId: expect.any(String),
    });
  });

  it('records native rectangle provenance for Align and Distribute transformations', () => {
    useSessionStore.setState({ documentKey: 'sha256:layout-source' });
    const source = (id: string, x: number, ref: string): PdfAnnotation => ({
      ...baseAnnotation(id, 1, x, 20),
      type: 'callout',
      data: {
        text: id,
        anchor: { x: x - 40, y: 40 },
        knee: { x: x - 15, y: 40 },
        nativeSourceRef: ref,
        nativeAppearanceImported: true,
      },
    });

    useAnnotationStore.getState().setAnnotations([
      source('left', 0, '10 0 R'),
      source('middle', 200, '11 0 R'),
      source('right', 500, '12 0 R'),
    ]);
    useAnnotationStore.getState().setSelection(['left', 'middle', 'right']);
    useAnnotationStore.getState().distributeSelection('horizontal');
    const middle = useAnnotationStore.getState().annotations.find((item) => item.id === 'middle')!;
    expect(middle.rect.x).toBe(250);
    expect(middle.data.nativeEditProvenance).toMatchObject({
      sourceRevision: 'sha256:layout-source',
      sourceRef: '11 0 R',
      fields: expect.arrayContaining(['rect']),
      commandId: expect.any(String),
    });
    expect(middle.data.nativeAppearanceDirty).toBe(true);

    useAnnotationStore.getState().setSelection(['left', 'middle']);
    useAnnotationStore.getState().alignSelection('left');
    const aligned = useAnnotationStore.getState().annotations.find((item) => item.id === 'middle')!;
    expect(aligned.rect.x).toBe(0);
    expect(aligned.data.nativeEditProvenance?.fields).toContain('rect');
  });

  it('add/update/delete manage selection state', () => {
    const store = useAnnotationStore.getState();

    store.addAnnotation(baseAnnotation('a1', 1, 10, 20));
    store.addAnnotation(baseAnnotation('a2', 1, 30, 40));

    let state = useAnnotationStore.getState();
    expect(state.annotations).toHaveLength(2);
    expect(state.selectedAnnotationIds).toEqual(['a2']);
    expect(state.activeAnnotationId).toBe('a2');

    store.updateAnnotation('a2', { rect: { x: 111, y: 222, width: 88, height: 55 } });
    state = useAnnotationStore.getState();
    expect(state.annotations.find((a) => a.id === 'a2')?.rect).toEqual({
      x: 111, y: 222, width: 88, height: 55,
    });

    store.deleteAnnotation('a2');
    state = useAnnotationStore.getState();
    expect(state.annotations.map((a) => a.id)).toEqual(['a1']);
    expect(state.activeAnnotationId).toBeNull();
    expect(state.selectedAnnotationIds).toEqual([]);
  });

  it('anchors callout arrow pointer and keeps anchor stationary when callout rect moves', () => {
    const store = useAnnotationStore.getState();
    const callout: PdfAnnotation = {
      id: 'c1',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 200, y: 100, width: 120, height: 60 },
      data: {
        anchor: { x: 50, y: 50 },
        knee: { x: 100, y: 50 },
        text: 'Callout test',
      },
      createdAt: 1,
      updatedAt: 1,
    };
    store.addAnnotation(callout);

    // Update only the rect (e.g. moving the text box)
    store.updateAnnotation('c1', {
      rect: { x: 300, y: 150, width: 120, height: 60 },
    });

    const updated = useAnnotationStore.getState().annotations.find((a) => a.id === 'c1');
    expect(updated?.rect).toEqual({ x: 300, y: 150, width: 120, height: 60 });
    // Anchor must NOT have shifted by dx=+100, dy=+50! It must remain anchored at 50, 50!
    expect(updated?.data.anchor).toEqual({ x: 50, y: 50 });
  });

  it('keeps native rich-text semantics read-only while allowing safe geometry and border edits', () => {
    const rich: PdfAnnotation = {
      ...baseAnnotation('rich-1', 1, 10, 20),
      data: {
        text: 'Rich baseline',
        fontSize: 12,
        textColor: '#112233',
        textAlign: 'left',
        nativeInterop: {
          fidelityClass: 'NATIVE_PRESERVED_READ_ONLY',
          reason: 'RICH_TEXT',
          richText: true,
          defaultStyle: true,
          protectedSnapshot: {
            type: 'textbox',
            text: 'Rich baseline',
            fontSize: 12,
            textColor: '#112233',
            textAlign: 'left',
          },
        },
      },
    };

    const store = useAnnotationStore.getState();
    store.setAnnotations([rich]);
    store.setSelection(['rich-1']);

    const before = useAnnotationStore.getState().annotations[0];

    store.updateAnnotation('rich-1', {
      type: 'callout',
      data: {
        ...before.data,
        text: 'Blocked plain-text edit',
        fontSize: 24,
        textColor: '#ff0000',
      },
    });

    let current = useAnnotationStore.getState().annotations[0];
    expect(current).toBe(before);
    expect(current.type).toBe('textbox');
    expect(current.data.text).toBe('Rich baseline');
    expect(current.data.fontSize).toBe(12);
    expect(current.data.textColor).toBe('#112233');
    expect(current.updatedAt).toBe(1);

    store.updateAnnotation('rich-1', {
      rect: { x: 30, y: 40, width: 120, height: 50 },
    });

    current = useAnnotationStore.getState().annotations[0];
    expect(current.rect).toEqual({ x: 30, y: 40, width: 120, height: 50 });
    expect(current.data.text).toBe('Rich baseline');

    store.updateStyleForSelection({
      fontSize: 30,
      textColor: '#ff0000',
      stroke: '#00ff00',
    });

    current = useAnnotationStore.getState().annotations[0];
    expect(current.data.fontSize).toBe(12);
    expect(current.data.textColor).toBe('#112233');
    expect(current.data.borderColor).toBe('#00ff00');

    const beforePage = current.pageNumber;
    store.updateAnnotation('rich-1', { pageNumber: 2 });
    expect(useAnnotationStore.getState().annotations[0].pageNumber).toBe(beforePage);

    store.copySelection();
    expect(useAnnotationStore.getState().clipboard).toHaveLength(1);

    store.duplicateSelection();
    expect(useAnnotationStore.getState().annotations).toHaveLength(2);
    const duplicated = useAnnotationStore.getState().annotations[1];
    expect(duplicated.id).not.toBe('rich-1');
    expect(duplicated.data.nativeInterop).toBeUndefined();
  });

  it('blocks cloning or structural reassignment when only a represented reply carries native rich text', () => {
    const thread: PdfAnnotation = {
      ...baseAnnotation('thread-rich-reply', 1, 10, 20),
      type: 'comment',
      data: {
        text: 'Plain root remains editable',
        review: {
          author: 'Reviewer',
          createdAt: 1,
          updatedAt: 1,
          status: 'open',
          replies: [
            {
              id: 'rich-reply',
              author: 'Reviewer Two',
              content: 'Native rich reply',
              createdAt: 1,
              nativeInterop: {
                fidelityClass: 'NATIVE_PRESERVED_READ_ONLY',
                reason: 'RICH_TEXT',
                richText: true,
                protectedContent: 'Native rich reply',
              },
            },
          ],
        },
      },
    };

    const store = useAnnotationStore.getState();
    store.setAnnotations([thread]);
    store.setSelection([thread.id]);

    store.updateAnnotation(thread.id, { type: 'textbox', pageNumber: 2 });
    let current = useAnnotationStore.getState().annotations[0];
    expect(current.type).toBe('comment');
    expect(current.pageNumber).toBe(1);

    store.updateAnnotation(thread.id, {
      data: { ...current.data, text: 'Plain root edit is still allowed' },
    });
    current = useAnnotationStore.getState().annotations[0];
    expect(current.data.text).toBe('Plain root edit is still allowed');

    const beforeReplyMutation = current;
    store.updateAnnotation(thread.id, {
      data: {
        ...current.data,
        review: {
          ...current.data.review!,
          replies: current.data.review!.replies.map((reply) =>
            reply.id === 'rich-reply'
              ? { ...reply, content: 'Blocked rich reply edit' }
              : reply),
        },
      },
    });
    current = useAnnotationStore.getState().annotations[0];
    expect(current).toBe(beforeReplyMutation);
    expect(current.data.review?.replies[0].content).toBe('Native rich reply');

    store.updateAnnotation(thread.id, {
      data: {
        ...current.data,
        review: {
          ...current.data.review!,
          replies: [],
        },
      },
    });
    current = useAnnotationStore.getState().annotations[0];
    expect(current.data.review?.replies).toHaveLength(1);
    expect(current.data.review?.replies[0].id).toBe('rich-reply');

    store.copySelection();
    expect(useAnnotationStore.getState().clipboard).toHaveLength(1);

    store.duplicateSelection();
    expect(useAnnotationStore.getState().annotations).toHaveLength(2);
    const threadDuplicated = useAnnotationStore.getState().annotations[1];
    expect(threadDuplicated.id).not.toBe('thread-rich-reply');
    expect(threadDuplicated.data.review?.replies[0].id).not.toBe('rich-reply');
    expect(threadDuplicated.data.review?.replies[0].content).toBe('Native rich reply');
  });

  it('setSelection normalizes unknown/duplicate ids and sets active id', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a1', 1, 0, 0), baseAnnotation('a2', 1, 0, 0)]);

    store.setSelection(['a2', 'missing', 'a2', 'a1']);
    const state = useAnnotationStore.getState();
    expect(state.selectedAnnotationIds).toEqual(['a2', 'a1']);
    expect(state.activeAnnotationId).toBe('a2');
  });

  it('keeps the active member when rebuilding a selection, until explicitly changed or excluded', async () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('first', 1, 10, 10), baseAnnotation('active', 1, 30, 10)]);
    store.setActiveAnnotationId('active');
    store.setSelection(['first', 'missing', 'active', 'first']);

    const state = useAnnotationStore.getState();
    expect(state.selectedAnnotationIds).toEqual(['first', 'active']);
    expect(state.activeAnnotationId).toBe('active');
    await state.updateAnnotation(state.activeAnnotationId!, { data: { text: 'editing the active box' } });
    expect(useAnnotationStore.getState().annotations.map(annotation => annotation.data.text)).toEqual([
      undefined, 'editing the active box',
    ]);

    store.setActiveAnnotationId('first');
    expect(useAnnotationStore.getState().activeAnnotationId).toBe('first');
    store.setSelection(['active']);
    expect(useAnnotationStore.getState().activeAnnotationId).toBe('active');
    store.setSelection(['missing']);
    expect(useAnnotationStore.getState()).toMatchObject({ selectedAnnotationIds: [], activeAnnotationId: null });
  });

  it('updateManyAnnotations only patches targeted records', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      baseAnnotation('a1', 1, 10, 10),
      baseAnnotation('a2', 2, 20, 20),
      baseAnnotation('a3', 3, 30, 30),
    ]);

    store.updateManyAnnotations([
      { id: 'a1', data: { pageNumber: 5 } },
      {
        id: 'a3',
        data: {
          data: {
            review: {
              author: 'Reviewer',
              createdAt: 1,
              updatedAt: 1,
              status: 'resolved',
              replies: [],
            },
          },
        },
      },
    ]);

    const state = useAnnotationStore.getState();
    expect(state.annotations.find((a) => a.id === 'a1')?.pageNumber).toBe(5);
    expect(state.annotations.find((a) => a.id === 'a2')?.pageNumber).toBe(2);
    expect(state.annotations.find((a) => a.id === 'a3')?.data.review?.status).toBe('resolved');
  });

  it('setReviewStatusForSelection writes only canonical review metadata', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a1', 1, 10, 10)]);
    store.setSelection(['a1']);

    store.setReviewStatusForSelection('resolved');

    const annotation = useAnnotationStore.getState().annotations[0];
    expect(annotation.data.review?.status).toBe('resolved');
    expect(annotation.data.review?.replies).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(annotation.data, 'reviewStatus')).toBe(false);
  });

  it('focused review actions update one annotation and append trimmed replies', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      baseAnnotation('a1', 1, 10, 10),
      baseAnnotation('a2', 1, 20, 20),
    ]);

    store.setReviewStatus('a1', 'resolved');
    store.addReviewReply('a1', '  Confirmed against source.  ', 'Reviewer');

    const state = useAnnotationStore.getState();
    const first = state.annotations.find((annotation) => annotation.id === 'a1');
    const second = state.annotations.find((annotation) => annotation.id === 'a2');

    expect(first?.data.review?.status).toBe('resolved');
    expect(first?.data.review?.replies).toHaveLength(1);
    expect(first?.data.review?.replies[0]).toMatchObject({
      author: 'Reviewer',
      content: 'Confirmed against source.',
    });
    expect(second?.data.review).toBeUndefined();
  });

  it('preserves multi-selection when setting its active member and clears the final toggle', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a',1,10,20),baseAnnotation('b',1,50,70)]);
    store.setSelection(['a','b']);
    store.setActiveAnnotationId('b');
    expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual(['a','b']);
    store.toggleSelection('b');
    expect(useAnnotationStore.getState().activeAnnotationId).toBe('a');
    store.toggleSelection('a');
    expect(useAnnotationStore.getState().activeAnnotationId).toBeNull();
    store.toggleSelection('missing');
    expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual([]);
  });

  it('pastes and duplicates a group without changing its relative geometry', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a',1,10,20),baseAnnotation('b',1,50,70)]);
    store.setSelection(['a','b']);
    store.copySelection();
    store.pasteClipboard(1);
    let state = useAnnotationStore.getState();
    let copies = state.annotations.filter(a => state.selectedAnnotationIds.includes(a.id));
    expect(copies).toHaveLength(2);
    expect(copies[1].rect.x-copies[0].rect.x).toBe(40);
    expect(copies[1].rect.y-copies[0].rect.y).toBe(50);
    store.duplicateSelection();
    state = useAnnotationStore.getState();
    copies = state.annotations.filter(a => state.selectedAnnotationIds.includes(a.id));
    expect(copies).toHaveLength(2);
    expect(copies[1].rect.y-copies[0].rect.y).toBe(50);
  });

  it('translates all callout branches and does not share nested clipboard geometry', () => {
    const store = useAnnotationStore.getState();
    const original: PdfAnnotation = {...baseAnnotation('branched',1,10,20),type:'callout',
      data:{anchor:{x:1,y:2},leaders:[{id:'l1',anchor:{x:1,y:2},knee:{x:5,y:6}},{id:'l2',anchor:{x:30,y:40}}]}};
    store.setAnnotations([original]); store.setSelection([original.id]); store.copySelection();
    store.pasteClipboard(1);
    const state = useAnnotationStore.getState();
    const pasted = state.annotations.find(a=>a.id!==original.id)!;
    expect(pasted.data.leaders).toEqual([{id:'l1',anchor:{x:19,y:20},knee:{x:23,y:24}},{id:'l2',anchor:{x:48,y:58}}]);
    expect(pasted.data.leaders).not.toBe(state.clipboard[0].data.leaders);
    expect(state.clipboard[0].data.leaders?.[1].anchor).toEqual({x:30,y:40});
    store.duplicateSelection();
    const duplicate=useAnnotationStore.getState().annotations.at(-1)!;
    expect(duplicate.data.leaders?.[1].anchor).toEqual({x:68,y:78});
  });

  it('copySelection + pasteClipboard clones and offsets geometry including callout points', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      {
        ...baseAnnotation('callout-1', 2, 50, 70),
        type: 'callout',
        data: {
          anchor: { x: 20, y: 30 },
          knee: { x: 45, y: 60 },
        },
      },
    ]);
    store.setSelection(['callout-1']);
    store.copySelection();
    store.pasteClipboard(4);

    const state = useAnnotationStore.getState();
    expect(state.annotations).toHaveLength(2);
    const pasted = state.annotations.find((a) => a.id !== 'callout-1');
    expect(pasted?.pageNumber).toBe(4);
    expect(pasted?.rect.x).toBe(68);
    expect(pasted?.rect.y).toBe(88);
    expect(pasted?.data.anchor).toEqual({ x: 38, y: 48 });
    expect(pasted?.data.knee).toEqual({ x: 63, y: 78 });
    expect(pasted?.createdAt).toBe(1700000000000);
    expect(state.selectedAnnotationIds).toEqual([pasted?.id]);
    nowSpy.mockRestore();
  });

  it('does not paste document-scoped native references into a different document', () => {
    useSessionStore.getState().setDocumentKey('first-document');
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('native', 1, 20, 30)]);
    store.setSelection(['native']);
    store.copySelection();
    useSessionStore.getState().setDocumentKey('second-document');
    store.setAnnotations([]);
    store.pasteClipboard(1);
    expect(useAnnotationStore.getState().annotations).toEqual([]);
    useSessionStore.getState().setDocumentKey('first-document');
    store.pasteClipboard(1);
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
  });

  it('applies inspector appearance fields and legacy style aliases to the actual annotation data', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('appearance', 1, 10, 20)]);
    store.setSelection(['appearance']);
    store.updateStyleForSelection({
      backgroundColor: '#112233', borderColor: '#445566', borderWidth: 0,
      borderStyle: 'dashed', opacity: 0, autoSize: false, locked: true,
    });
    expect(useAnnotationStore.getState().annotations[0].data).toMatchObject({
      backgroundColor: '#112233', borderColor: '#445566', borderWidth: 0,
      borderStyle: 'dashed', opacity: 0, autoSize: false, locked: true,
    });
    // A locked annotation ignores style edits until it is unlocked.
    store.updateStyleForSelection({ fill: '#abcdef', stroke: '#fedcba', strokeWidth: 2 });
    expect(useAnnotationStore.getState().annotations[0].data).toMatchObject({
      backgroundColor: '#112233', borderColor: '#445566', borderWidth: 0,
    });
    store.updateStyleForSelection({ locked: false });
    store.updateStyleForSelection({ fill: '#abcdef', stroke: '#fedcba', strokeWidth: 2 });
    expect(useAnnotationStore.getState().annotations[0].data).toMatchObject({
      backgroundColor: '#abcdef', borderColor: '#fedcba', borderWidth: 2, locked: false,
    });
  });

  it('does not recolor imported stamp artwork through a multi-selection style update', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      { ...baseAnnotation('imported', 1, 10, 20), type: 'stamp', data: { hasCustomAppearance: true, nativeStampAppearanceKind: 'imported' } },
      { ...baseAnnotation('new', 1, 40, 20), type: 'stamp', data: {} },
    ]);
    store.setSelection(['imported', 'new']);
    store.updateStyleForSelection({ backgroundColor: '#00ff00', locked: true });
    const items = useAnnotationStore.getState().annotations;
    expect(items[0].data.backgroundColor).toBeUndefined();
    expect(items[0].data.locked).toBe(true);
    expect(items[1].data.backgroundColor).toBe('#00ff00');
    expect(items[1].data.locked).toBe(true);
  });

  it('applies explicit target-specific appearance patches without changing selection, geometry or content', async () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      { ...baseAnnotation('line', 1, 10, 20), type: 'line', data: { points: [1, 2, 3, 4] } },
      { ...baseAnnotation('box', 1, 40, 20), data: { text: 'Keep' } },
      { ...baseAnnotation('locked', 1, 70, 20), data: { locked: true } },
    ]);
    store.setSelection(['box']);
    expect(await store.applyAppearancePatches([
      { id: 'line', patch: { borderColor: '#ff0000', backgroundColor: '#ffffff' } },
      { id: 'box', patch: { fontSize: 18, text: 'Do not copy' } },
      { id: 'locked', patch: { fontSize: 20 } },
    ])).toBe(true);
    const state = useAnnotationStore.getState();
    expect(state.selectedAnnotationIds).toEqual(['box']);
    expect(state.annotations[0].data).toMatchObject({ borderColor: '#ff0000', points: [1, 2, 3, 4] });
    expect(state.annotations[0].data.backgroundColor).toBeUndefined();
    expect(state.annotations[1].data).toMatchObject({ fontSize: 18, text: 'Keep' });
    expect(state.annotations[2].data).toMatchObject({ locked: true });
    expect(state.annotations[2].data.fontSize).toBeUndefined();
    expect(await store.applyAppearancePatches([{ id: 'box', patch: { fontSize: 18 } }])).toBe(false);
  });

  it('reports heterogeneous lock and unlock outcomes through the batch path',async()=>{
    const store=useAnnotationStore.getState();
    store.setAnnotations([{...baseAnnotation('locked',1,10,20),data:{locked:true}},baseAnnotation('open',1,30,20)]);
    store.setSelection(['locked','open']);
    const first=await store.toggleLockSelection();
    expect(first.items.map(item=>item.status)).toEqual(['unchanged-or-unsupported','changed']);
    expect(useAnnotationStore.getState().annotations.every(a=>a.data.locked)).toBe(true);
    const second=await store.toggleLockSelection();
    expect(second.items.map(item=>item.status)).toEqual(['changed','changed']);
    expect(useAnnotationStore.getState().annotations.every(a=>!a.data.locked)).toBe(true);
  });

  it('returns duplicate outcomes while keeping source geometry and lock state',async()=>{
    const store=useAnnotationStore.getState();
    const locked={...baseAnnotation('locked',1,20,30),data:{locked:true}};
    store.setAnnotations([locked]);store.setSelection(['locked']);
    const result=await store.duplicateSelection();
    expect(result.committed).toBe(true);
    expect(result.items).toEqual([{id:'locked',status:'changed'}]);
    const items=useAnnotationStore.getState().annotations;
    expect(items).toHaveLength(2);
    expect(items[0].rect).toEqual(locked.rect);
    expect(items[1].data.locked).toBe(true);
    expect(items[1].rect.x).toBe(40);
  });

  it('returns confirmed clipboard outcomes without replacing the original clipboard',async()=>{
    const store=useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a',1,10,20),baseAnnotation('b',1,40,20)]);
    store.setSelection(['a','b']);store.copySelection();
    const clipboard=useAnnotationStore.getState().clipboard;
    const result=await store.pasteClipboard(1);
    expect(result.committed).toBe(true);
    expect(result.items.map(item=>item.status)).toEqual(['changed','changed']);
    expect(useAnnotationStore.getState().annotations).toHaveLength(4);
    expect(useAnnotationStore.getState().clipboard).toBe(clipboard);
  });

  it('retains unrelated annotation references during a group mutation',async()=>{
    const store=useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('a',1,10,10),baseAnnotation('b',1,80,40),baseAnnotation('untouched',2,10,20)]);
    const original=useAnnotationStore.getState().annotations[2];
    store.setSelection(['a','b']);
    await store.alignSelection('left');
    expect(useAnnotationStore.getState().annotations[2]).toBe(original);
  });

  it('deletes compatible siblings while retaining native objects with unavailable identity and locked objects',async()=>{
    const store=useAnnotationStore.getState();
    useSessionStore.setState({documentKey:'delete-partial'});
    useAnnotationStore.setState({nativeIntegrity:{status:'INCOMPLETE',documentKey:'delete-partial'}});
    store.setAnnotations([baseAnnotation('app',1,10,10),
      {...baseAnnotation('native',1,50,20),data:{nativeSourceRef:'5 0 R'}},
      {...baseAnnotation('locked',1,100,20),data:{locked:true}}]);
    store.setSelection(['app','native','locked']);
    const result=await store.deleteSelection();
    expect(result.committed).toBe(true);
    expect(result.items.map(item=>item.status)).toEqual(['changed','unresolved','locked']);
    expect(useAnnotationStore.getState().annotations.map(item=>item.id)).toEqual(['native','locked']);
    expect(useAnnotationStore.getState()).toMatchObject({ selectedAnnotationIds: ['native', 'locked'], activeAnnotationId: 'native' });
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
  });

  it('keeps a non-first active survivor after partial delete and restores the records on Undo/Redo', async () => {
    const store = useAnnotationStore.getState();
    useSessionStore.getState().openDocument({ documentKey: 'selection-partial-delete',
      fileName: 'selection.pdf', bytes: Uint8Array.of(1), pageCount: 1 });
    useAnnotationStore.setState({ nativeIntegrity: { status: 'COMPLETE', documentKey: 'selection-partial-delete' } });
    store.setAnnotations([
      { ...baseAnnotation('first-survivor', 1, 10, 10), data: { locked: true } },
      baseAnnotation('removed', 1, 30, 10),
      { ...baseAnnotation('active-survivor', 1, 50, 10), data: { locked: true } },
    ]);
    store.setSelection(['first-survivor', 'removed', 'active-survivor']);
    store.setActiveAnnotationId('active-survivor');
    const result = await store.deleteSelection();
    expect(result.items.map(item => item.status)).toEqual(['locked', 'changed', 'locked']);
    const current = () => useAnnotationStore.getState();
    expect(current()).toMatchObject({
      selectedAnnotationIds: ['first-survivor', 'active-survivor'],
      activeAnnotationId: 'active-survivor',
    });
    const persist = vi.spyOn(annotationPersistence, 'saveAnnotations').mockResolvedValue(undefined);
    try {
      expect(await applyUndo()).toBe(true);
      expect(current().annotations.map(annotation => annotation.id)).toEqual([
        'first-survivor', 'removed', 'active-survivor',
      ]);
      // History replacement deliberately resets annotation selection.
      expect(current()).toMatchObject({ selectedAnnotationIds: [], activeAnnotationId: null });
      expect(await applyRedo()).toBe(true);
      expect(current().annotations.map(annotation => annotation.id)).toEqual(['first-survivor', 'active-survivor']);
      expect(current()).toMatchObject({ selectedAnnotationIds: [], activeAnnotationId: null });
    } finally {
      persist.mockRestore();
    }
  });

  it('aligns separately per page and returns confirmed per-object outcomes',async()=>{
    const store=useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('p1a',1,10,10),baseAnnotation('p1b',1,80,40),
      baseAnnotation('p2a',2,200,10),baseAnnotation('p2b',2,300,40)]);
    store.setSelection(['p1a','p1b','p2a','p2b']);
    const result=await store.alignSelection('left');
    expect(result.committed).toBe(true);
    expect(useAnnotationStore.getState().annotations.map(a=>a.rect.x)).toEqual([10,10,200,200]);
    expect(result.items.map(a=>a.status)).toEqual(['unchanged-or-unsupported','changed','unchanged-or-unsupported','changed']);
  });

  it('alignSelection ignores locked annotations and moves unlocked records', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      { ...baseAnnotation('a1', 1, 10, 10), data: { locked: true } },
      baseAnnotation('a2', 1, 100, 40),
      baseAnnotation('a3', 1, 200, 70),
    ]);
    store.setSelection(['a1', 'a2', 'a3']);

    store.alignSelection('left');
    const state = useAnnotationStore.getState();
    expect(state.annotations.find((a) => a.id === 'a1')?.rect.x).toBe(10);
    expect(state.annotations.find((a) => a.id === 'a2')?.rect.x).toBe(10);
    expect(state.annotations.find((a) => a.id === 'a3')?.rect.x).toBe(10);
  });

  it('records revision-aware annotation mutations without retaining PDF bytes', () => {
    const revisionStore = new MemoryRevisionStore({
      id: 'annotation-history-revisions',
    });
    registerWorkingRevisionStore(revisionStore);

    useSessionStore.getState().openDocument({
      documentKey: 'doc-annotations',
      revisionStoreId: revisionStore.id,
      originalRevisionId: 'doc-annotations',
      activeRevisionId: 'doc-annotations',
      fileName: 'annotations.pdf',
      bytes: new Uint8Array([1]),
      pageCount: 1,
    });

    useAnnotationStore.getState().addAnnotation(baseAnnotation('history-a1', 1, 10, 20));

    const history = useHistoryStore.getState();
    expect(history.undoStack).toHaveLength(1);
    expect(history.undoStack[0]?.command.type).toBe('ANNOTATION_CHANGE');
    expect(history.undoStack[0]?.before.revision).toEqual({
      storeId: revisionStore.id,
      revisionId: 'doc-annotations',
    });
    expect(history.undoStack[0]?.after.revision).toEqual({
      storeId: revisionStore.id,
      revisionId: 'doc-annotations',
    });
    expect(history.undoStack[0]?.before.bytes).toBeUndefined();
    expect(history.undoStack[0]?.after.bytes).toBeUndefined();
    expect(history.retainedBytes).toBe(0);
    expect(history.undoStack[0]?.after.annotations.map((annotation) => annotation.id)).toEqual([
      'history-a1',
    ]);
  });


  it('upgrades legacy pageNumber annotations to PageId when a PageGraph session is active', () => {
    useSessionStore.getState().openDocument({
      documentKey: 'doc-anchors',
      fileName: 'anchors.pdf',
      bytes: new Uint8Array([1]),
      pageCount: 2,
      pageGraph: {
        pages: [
          {
            pageId: 'page-a',
            documentKey: 'doc-anchors',
            originalPageNumber: 1,
            currentIndex: 0,
            width: 595,
            height: 842,
            rotation: 0,
          },
          {
            pageId: 'page-b',
            documentKey: 'doc-anchors',
            originalPageNumber: 2,
            currentIndex: 1,
            width: 595,
            height: 842,
            rotation: 0,
          },
        ],
      },
    });

    useAnnotationStore.getState().setAnnotations([
      baseAnnotation('legacy', 2, 10, 20),
    ]);

    expect(useAnnotationStore.getState().annotations[0]).toMatchObject({
      id: 'legacy',
      pageId: 'page-b',
      pageNumber: 2,
    });
  });

  it('retargets pasted annotations to the destination PageId', () => {
    useSessionStore.getState().openDocument({
      documentKey: 'doc-paste',
      fileName: 'paste.pdf',
      bytes: new Uint8Array([1]),
      pageCount: 2,
      pageGraph: {
        pages: [
          {
            pageId: 'page-1',
            documentKey: 'doc-paste',
            originalPageNumber: 1,
            currentIndex: 0,
            width: 595,
            height: 842,
            rotation: 0,
          },
          {
            pageId: 'page-2',
            documentKey: 'doc-paste',
            originalPageNumber: 2,
            currentIndex: 1,
            width: 595,
            height: 842,
            rotation: 0,
          },
        ],
      },
    });

    const store = useAnnotationStore.getState();
    store.setAnnotations([baseAnnotation('copy-me', 1, 10, 20)]);
    store.setSelection(['copy-me']);
    store.copySelection();
    store.pasteClipboard(2);

    const pasted = useAnnotationStore.getState().annotations.find(
      (annotation) => annotation.id !== 'copy-me',
    );
    expect(pasted).toMatchObject({
      pageId: 'page-2',
      pageNumber: 2,
    });
  });

});
