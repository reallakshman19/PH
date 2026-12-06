import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { MemoryHistoryJournalStore } from '@/adapters/history-journal/MemoryHistoryJournalStore';
import { MemoryRevisionStore } from '@/adapters/revision-store/MemoryRevisionStore';
import {
  enqueueDocumentOperation,
  resetDocumentOperationQueueForTests,
} from '@/core/commands/documentOperationQueue';
import {
  clearHistoryJournalStoreRegistryForTests,
  registerHistoryJournalStore,
} from '@/core/document-history/journal/registry';
import {
  createInitialHistoryJournalManifest,
} from '@/core/document-history/journal/types';
import { useHistoryStore } from '@/core/document-history/store';
import {
  clearWorkingRevisionStoreRegistryForTests,
  registerWorkingRevisionStore,
} from '@/core/revision-store/registry';
import { useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import type { PdfAnnotation } from './types';
import { useAnnotationStore } from './store';

function annotation(
  id: string,
  overrides: Partial<PdfAnnotation> = {},
): PdfAnnotation {
  return {
    id,
    type: 'textbox',
    pageNumber: 1,
    rect: {
      x: 10,
      y: 20,
      width: 100,
      height: 40,
    },
    data: {},
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

async function drainDocumentQueue(): Promise<void> {
  await enqueueDocumentOperation(() => undefined);
}

describe('annotation store durable history', () => {
  beforeEach(() => {
    resetDocumentOperationQueueForTests();
    useSessionStore.getState().clearDocument();
    useHistoryStore.getState().clear();
    useAnnotationStore.setState({
      annotations: [],
      activeAnnotationId: null,
      selectedAnnotationIds: [],
      clipboard: [],
    });
    useWriterV2Store.getState().clearWriterV2();
    clearWorkingRevisionStoreRegistryForTests();
    clearHistoryJournalStoreRegistryForTests();
  });

  async function openJournalAwareSession(key = 'sha256:one', suffix = '') {
    const revisions = new MemoryRevisionStore({
      id: 'annotation-durable-revisions' + suffix,
    });
    registerWorkingRevisionStore(revisions);

    const journal = new MemoryHistoryJournalStore({
      id: 'annotation-durable-journal' + suffix,
    });
    registerHistoryJournalStore(journal);

    await journal.save(
      createInitialHistoryJournalManifest({
        journalId: 'history-annotations' + suffix,
        revisionStoreId: revisions.id,
        revisionId: key,
        fileName: 'fixture.pdf',
      }),
    );

    useSessionStore.getState().openDocument({
      documentKey: key,
      revisionStoreId: revisions.id,
      originalRevisionId: key,
      activeRevisionId: key,
      historyJournalStoreId: journal.id,
      historyJournalId: 'history-annotations' + suffix,
      historyJournalPersistent: false,
      fileName: 'fixture.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    return journal;
  }

  it('commits a journal-aware annotation edit with a state checkpoint', async () => {
    const journal = await openJournalAwareSession();

    useAnnotationStore
      .getState()
      .addAnnotation(annotation('a1'));

    await drainDocumentQueue();

    expect(
      useAnnotationStore
        .getState()
        .annotations.map((item) => item.id),
    ).toEqual(['a1']);

    const transaction =
      useHistoryStore.getState().undoStack.at(-1);
    expect(transaction?.command.type).toBe(
      'ANNOTATION_CHANGE',
    );

    await expect(
      journal.load('history-annotations'),
    ).resolves.toMatchObject({
      activeRevisionId: 'sha256:one',
      activeTransactionId: transaction?.id,
      entries: [{
        transactionId: transaction?.id,
        command: {
          type: 'ANNOTATION_CHANGE',
        },
        beforeRevision: {
          revisionId: 'sha256:one',
        },
        afterRevision: {
          revisionId: 'sha256:one',
        },
      }],
      checkpoints: [
        { kind: 'ADMISSION' },
        {
          kind: 'BARRIER',
          transactionId: transaction?.id,
          statePayload: {
            annotations: [{
              id: 'a1',
            }],
          },
        },
      ],
    });
  });

  it('commits a comment, reply, and review state with optional metadata', async () => {
    const journal = await openJournalAwareSession();
    const store = useAnnotationStore.getState();
    store.addAnnotation(annotation('comment-1', {
      type: 'comment',
      data: { text: 'Review this', author: 'Current User' },
    }));
    await drainDocumentQueue();
    store.addReviewReply('comment-1', 'Reply to comment');
    await drainDocumentQueue();
    store.setReviewStatus('comment-1', 'resolved');
    await drainDocumentQueue();
    expect(useAnnotationStore.getState().annotations[0]?.data.review).toMatchObject({
      status: 'resolved',
      replies: [{ content: 'Reply to comment' }],
    });
    const manifest = await journal.load('history-annotations');
    expect(manifest?.entries).toHaveLength(3);
    expect(manifest?.checkpoints.at(-1)?.statePayload?.annotations[0]?.data.review).toMatchObject({
      status: 'resolved',
      replies: [{ content: 'Reply to comment' }],
    });
  });

  it('derives rapid queued annotation edits from sequential committed state', async () => {
    const journal = await openJournalAwareSession();

    const store = useAnnotationStore.getState();
    store.addAnnotation(annotation('a1'));
    store.addAnnotation(annotation('a2'));

    await drainDocumentQueue();

    expect(
      useAnnotationStore
        .getState()
        .annotations.map((item) => item.id),
    ).toEqual(['a1', 'a2']);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(2);

    const manifest =
      await journal.load('history-annotations');
    expect(manifest?.entries).toHaveLength(2);
    expect(manifest?.activeTransactionId).toBe(
      useHistoryStore.getState().undoStack.at(-1)?.id,
    );
    expect(
      manifest?.checkpoints
        .filter((checkpoint) =>
          checkpoint.kind === 'BARRIER'
        )
        .at(-1)
        ?.statePayload
        ?.annotations
        .map((item) => item.id),
    ).toEqual(['a1', 'a2']);
  });

  it('rejects unsafe custom stamp data before applying annotation state', async () => {
    const journal = await openJournalAwareSession();

    useAnnotationStore.getState().addAnnotation(
      annotation('unsafe-stamp', {
        type: 'stamp',
        data: {
          stampImageDataUrl:
            'data:image/png;base64,AAAA',
        },
      }),
    );

    await drainDocumentQueue();

    expect(
      useAnnotationStore.getState().annotations,
    ).toEqual([]);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(0);
    await expect(
      journal.load('history-annotations'),
    ).resolves.toMatchObject({
      activeTransactionId: null,
      entries: [],
    });
  });

  it('retains annotation, history and session dirty state when journal save fails', async () => {
    const journal = await openJournalAwareSession();
    vi.spyOn(journal, 'save').mockRejectedValueOnce(
      new Error('journal write failed'),
    );

    useAnnotationStore
      .getState()
      .addAnnotation(annotation('a1'));

    await drainDocumentQueue();

    expect(
      useAnnotationStore.getState().annotations,
    ).toEqual([expect.objectContaining({id: 'a1'})]);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(1);
    expect(useSessionStore.getState().isDirty).toBe(
      true,
    );
    await expect(
      journal.load('history-annotations'),
    ).resolves.toMatchObject({
      activeTransactionId: null,
      entries: [],
    });
  });

  it('preserves the latest selection and clipboard during asynchronous durable preparation', async () => {
    const journal=await openJournalAwareSession();
    const store=useAnnotationStore.getState();
    store.setAnnotations([annotation('a1'),annotation('a2')]);
    store.setSelection(['a1']);
    const originalLoad=journal.load.bind(journal);
    let resume!:()=>void;
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    const pending=new Promise<void>(resolve=>{resume=resolve;});
    vi.spyOn(journal,'load').mockImplementationOnce(async id=>{entered();await pending;return originalLoad(id);});
    const edit=store.updateManyAnnotations([{id:'a1',data:{rect:{x:30,y:20,width:100,height:40}}}]);
    await ready;
    store.setSelection(['a2']);store.copySelection();
    resume();
    await expect(edit).resolves.toBe(true);
    expect(useAnnotationStore.getState().activeAnnotationId).toBe('a2');
    expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual(['a2']);
    expect(useAnnotationStore.getState().clipboard.map(item=>item.id)).toEqual(['a2']);
    expect(useAnnotationStore.getState().annotations[0].rect.x).toBe(30);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
  });

  it('commits a durable paste without stealing a newer selection', async () => {
    const journal = await openJournalAwareSession();
    const store = useAnnotationStore.getState();
    store.setAnnotations([annotation('a1'), annotation('a2')]);
    store.setSelection(['a1']);
    store.copySelection();
    const originalLoad = journal.load.bind(journal);
    let enter!: () => void;
    let resume!: () => void;
    const ready = new Promise<void>(resolve => { enter = resolve; });
    const pending = new Promise<void>(resolve => { resume = resolve; });
    vi.spyOn(journal, 'load').mockImplementationOnce(async id => {
      enter();
      await pending;
      return originalLoad(id);
    });
    const paste = store.pasteClipboard(1);
    await ready;
    store.setSelection(['a2']);
    resume();
    await expect(paste).resolves.toMatchObject({ committed: true });
    expect(useAnnotationStore.getState().annotations).toHaveLength(3);
    expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual(['a2']);
    expect(useAnnotationStore.getState().activeAnnotationId).toBe('a2');
  });

  it('keeps legacy no-journal annotation mutation synchronous', () => {
    useSessionStore.getState().openDocument({
      documentKey: 'legacy-doc',
      fileName: 'legacy.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    useAnnotationStore
      .getState()
      .addAnnotation(annotation('legacy-a1'));

    expect(
      useAnnotationStore
        .getState()
        .annotations.map((item) => item.id),
    ).toEqual(['legacy-a1']);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(1);
  });

  it('keeps selection and hydration operations synchronous', () => {
    const store = useAnnotationStore.getState();
    store.setAnnotations([
      annotation('a1'),
      annotation('a2'),
    ]);
    store.setSelection(['a2']);

    expect(
      useAnnotationStore.getState(),
    ).toMatchObject({
      selectedAnnotationIds: ['a2'],
      activeAnnotationId: 'a2',
    });

    store.copySelection();
    expect(
      useAnnotationStore.getState().clipboard
        .map((item) => item.id),
    ).toEqual(['a2']);
  });

  it('rejects duplicate ID in durable and legacy mutations without new history', async () => {
    const journal = await openJournalAwareSession();
    const store = useAnnotationStore.getState();
    store.addAnnotation(annotation('same-id'));
    await drainDocumentQueue();
    store.addAnnotation(annotation('same-id', { pageNumber: 2 }));
    await drainDocumentQueue();
    expect(useAnnotationStore.getState().annotations).toMatchObject([{ id: 'same-id', pageNumber: 1 }]);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect((await journal.load('history-annotations'))?.entries).toHaveLength(1);
    useSessionStore.getState().clearDocument();
    useHistoryStore.getState().clear();
    useAnnotationStore.getState().setAnnotations([]);
    useSessionStore.getState().openDocument({documentKey:'legacy',fileName:'legacy.pdf',bytes:Uint8Array.from([1]),pageCount:2});
    store.addAnnotation(annotation('same-id'));
    store.addAnnotation(annotation('same-id', {pageNumber:2}));
    expect(useAnnotationStore.getState().annotations).toMatchObject([{id:'same-id',pageNumber:1}]);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
  });

  it('rejects queued add/update/delete/reply/status from A before B derives state', async () => {
    await openJournalAwareSession();
    const store = useAnnotationStore.getState();
    store.addAnnotation(annotation('shared', {type:'comment', data:{text:'A'}}));
    await drainDocumentQueue();
    let release!: () => void;
    const blocker = enqueueDocumentOperation(() => new Promise<void>(resolve => {release=resolve;}));
    await Promise.resolve();
    store.addAnnotation(annotation('stale-queued'));
    store.updateAnnotation('shared', {data:{text:'stale-update'}});
    store.addReviewReply('shared','stale-reply');
    store.setReviewStatus('shared','resolved');
    store.deleteAnnotation('shared');
    const journalB = await openJournalAwareSession('sha256:two','-B');
    store.setAnnotations([annotation('shared',{type:'comment',data:{text:'B'}})]);
    useHistoryStore.getState().clear();
    release();
    await blocker;
    await drainDocumentQueue();
    expect(useAnnotationStore.getState().annotations).toMatchObject([{id:'shared',data:{text:'B'}}]);
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    expect(useSessionStore.getState().isDirty).toBe(false);
    expect((await journalB.load('history-annotations-B'))?.entries).toHaveLength(0);
  });
});
