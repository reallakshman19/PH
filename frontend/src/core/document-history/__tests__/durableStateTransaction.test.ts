import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryHistoryJournalStore } from '@/adapters/history-journal/MemoryHistoryJournalStore';
import { MemoryRevisionStore } from '@/adapters/revision-store/MemoryRevisionStore';
import {
  materializePdfCommand,
} from '@/core/commands/types';
import {
  enqueueDocumentOperation,
  resetDocumentOperationQueueForTests,
} from '@/core/commands/documentOperationQueue';
import {
  clearHistoryJournalStoreRegistryForTests,
  registerHistoryJournalStore,
  resolveHistoryJournalStore,
  hasVolatileHistory,
} from '../journal/registry';
import {
  createInitialHistoryJournalManifest,
} from '../journal/types';
import {
  clearWorkingRevisionStoreRegistryForTests,
  registerWorkingRevisionStore,
} from '@/core/revision-store/registry';
import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { applyPageScaleCalibration } from '@/core/annotations/scaleController';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { useHistoryStore } from '../store';
import {
  cloneAnnotationHistoryPair,
  writerHistoryState,
  type StateHistorySnapshot,
} from '../stateTransaction';
import {
  commitDurableStateMutation,
  commitDurableStateTransaction,
  StaleDurableStateMutationError,
} from '../durableStateTransaction';

function state(
  annotationText: string,
): StateHistorySnapshot {
  return {
    annotations: annotationText
      ? [{
          id: 'annotation-1',
          type: 'textbox',
          pageNumber: 1,
          rect: {
            x: 10,
            y: 20,
            width: 100,
            height: 30,
          },
          data: {
            text: annotationText,
          },
          createdAt: 1,
          updatedAt: 2,
        }]
      : [],
    writer: {
      documentMode: 'pdfOverlay',
      elements: [],
      selectedIds: [],
      activeId: null,
    },
  };
}

function command() {
  return materializePdfCommand(
    {
      type: 'ANNOTATION_CHANGE',
      payload: {
        action: 'Edit annotations',
        annotationIds: ['annotation-1'],
      },
    },
    'annotation-store',
    'sha256:one',
    {
      id: 'annotation-command',
      createdAt: '2026-09-19T00:00:00.000Z',
    },
  );
}

describe('commitDurableStateTransaction', () => {
  beforeEach(() => {
    resetDocumentOperationQueueForTests();
    useHistoryStore.getState().clear();
    useSessionStore.getState().clearDocument();
    useOcrStore.getState().clearOcr();
    clearWorkingRevisionStoreRegistryForTests();
    clearHistoryJournalStoreRegistryForTests();
  });

  async function openJournalAwareSession() {
    const revisions = new MemoryRevisionStore({
      id: 'state-revisions',
    });
    registerWorkingRevisionStore(revisions);

    const journal = new MemoryHistoryJournalStore({
      id: 'state-journal',
    });
    registerHistoryJournalStore(journal);
    await journal.save(
      createInitialHistoryJournalManifest({
        journalId: 'history-state',
        revisionStoreId: revisions.id,
        revisionId: 'sha256:one',
        fileName: 'fixture.pdf',
      }),
    );

    useSessionStore.getState().openDocument({
      documentKey: 'sha256:one',
      revisionStoreId: revisions.id,
      originalRevisionId: 'sha256:one',
      activeRevisionId: 'sha256:one',
      historyJournalStoreId: journal.id,
      historyJournalId: 'history-state',
      historyJournalPersistent: false,
      fileName: 'fixture.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    return journal;
  }

  it('shares unchanged snapshot objects within a history pair without retaining live top-level objects',()=>{
    const first=state('first').annotations[0];
    const other={...first,id:'unchanged'};
    const changed={...first,data:{...first.data,text:'second'}};
    const pair=cloneAnnotationHistoryPair([first,other],[changed,other]);
    expect(pair.before).not.toBe(pair.after);
    expect(pair.before[1]).toBe(pair.after[1]);
    expect(pair.before[1]).not.toBe(other);
    expect(pair.before[0]).not.toBe(pair.after[0]);
    expect(pair.before[0].data).not.toBe(first.data);
    expect(pair.before[0].data.text).toBe('first');
    expect(pair.after[0].data.text).toBe('second');
  });

  it('queues scale changes against the latest geometry and journals the final calibration', async () => {
    const journal = await openJournalAwareSession();
    const at100 = { scaleRatio: 100, unit: 'mm', precision: 0 } as const;
    const at200 = { ...at100, scaleRatio: 200 };
    const at400 = { ...at100, scaleRatio: 400 };
    const annotations = useAnnotationStore.getState();
    annotations.setPageCalibration(1, at100);
    annotations.setAnnotations([{
      id: 'run', type: 'perimeter-takeoff', pageNumber: 1,
      rect: { x: 0, y: 0, width: 72, height: 4 },
      data: { points: [0, 0, 72, 0], coordinateSpace: 'page', isPipeRun: true },
      createdAt: 1, updatedAt: 1,
    }]);
    const options = { rescaleGeometry: true, anchorMode: 'origin' } as const;

    await expect(Promise.all([
      applyPageScaleCalibration(1, at200, 'page', options),
      applyPageScaleCalibration(1, at400, 'page', options),
    ])).resolves.toEqual([true, true]);
    expect(useAnnotationStore.getState().annotations[0].data.points).toEqual([0, 0, 18, 0]);
    expect(useAnnotationStore.getState().pageCalibrations[1]).toEqual(at400);
    const undoStack = useHistoryStore.getState().undoStack;
    expect(undoStack).toHaveLength(2);
    expect(undoStack[1].before.pageCalibrations?.[1]).toEqual(at200);
    const manifest = await journal.load('history-state');
    expect(manifest?.checkpoints.at(-1)?.statePayload).toMatchObject({
      pageCalibrations: { 1: at400 },
      annotations: [{ data: { points: [0, 0, 18, 0] } }],
    });
  });

  it('commits a same-revision state checkpoint and shared history transaction id', async () => {
    const journal =
      await openJournalAwareSession();
    let applied = false;

    await expect(
      commitDurableStateTransaction({
        command: command(),
        label: 'Edit annotations',
        before: state('before'),
        after: state('after'),
        apply: () => {
          applied = true;
        },
        rollback: () => {
          applied = false;
        },
      }),
    ).resolves.toBe(true);

    expect(applied).toBe(true);
    const transaction =
      useHistoryStore.getState().undoStack.at(-1);
    expect(transaction).toBeDefined();

    await expect(
      journal.load('history-state'),
    ).resolves.toMatchObject({
      activeRevisionId: 'sha256:one',
      activeTransactionId: transaction?.id,
      entries: [{
        transactionId: transaction?.id,
        disposition: 'CHECKPOINT_REQUIRED',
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
            schemaVersion: 2,
            pageCount: 1,
            documentKey: 'sha256:one',
            currentPage: 1,
            annotations: [{
              data: { text: 'after' },
            }],
            ocr: {
              result: null,
              corrections: [],
              regions: [],
              selectedPageIndexes: [],
              reviewFocus: null,
            },
          },
        },
      ],
    });
  });

  it('rejects unsafe state before calling apply', async () => {
    await openJournalAwareSession();
    const apply = vi.fn();

    const unsafe = state('after');
    unsafe.annotations[0]!.data.stampImageDataUrl =
      'data:image/png;base64,AAAA';

    await expect(
      commitDurableStateTransaction({
        command: command(),
        label: 'Unsafe annotations',
        before: state('before'),
        after: unsafe,
        apply,
        rollback: vi.fn(),
      }),
    ).rejects.toThrow(/inline data URI/);

    expect(apply).not.toHaveBeenCalled();
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(0);
  });

  it('rolls caller state and history back when journal save fails', async () => {
    const journal =
      await openJournalAwareSession();
    vi.spyOn(journal, 'save').mockRejectedValueOnce(
      new Error('journal write failed'),
    );

    let value = 'before';

    await expect(
      commitDurableStateTransaction({
        command: command(),
        label: 'Failed annotation edit',
        before: state('before'),
        after: state('after'),
        apply: () => {
          value = 'after';
          useSessionStore.getState().setDirty(true);
        },
        rollback: () => {
          value = 'before';
        },
      }),
    ).rejects.toThrow(/journal write failed/);

    expect(value).toBe('before');
    expect(useSessionStore.getState().isDirty).toBe(false);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(0);
    await expect(
      journal.load('history-state'),
    ).resolves.toMatchObject({
      activeTransactionId: null,
      entries: [],
    });
  });

  it.each(['pdfOverlay','blankDocument'] as const)('retains Writer mode through repeated snapshot construction: %s',mode=>{
    const fromLive=writerHistoryState({elements:[],selectedIds:[],activeId:null,documentMeta:{mode}});
    expect(writerHistoryState(fromLive)).toEqual(fromLive);
    expect(fromLive.documentMode).toBe(mode);
  });

  it('retains the actual applied model and matching undo cursor when rollback itself fails',async()=>{
    const journal=await openJournalAwareSession();
    vi.spyOn(journal,'save').mockRejectedValueOnce(new Error('publication failed'));
    let current=state('before');
    const before=current,after=state('after');
    await expect(commitDurableStateTransaction({
      command:command(),label:'Rollback fault',before,after,
      readCurrentState:()=>current,
      apply:()=>{current=after;useSessionStore.getState().setDirty(true);},
      rollback:()=>{throw new Error('rollback failed');},
    })).resolves.toBe(true);
    expect(current).toBe(after);
    expect(useHistoryStore.getState().peekUndo()?.after.annotations[0].data.text).toBe('after');
    expect(useHistoryStore.getState().peekUndo()?.after.writer?.documentMode).toBe('pdfOverlay');
    expect(hasVolatileHistory(journal.id,'history-state')).toBe(true);
  });

  it('retains a partial surviving model without issuing native mutation authority',async()=>{
    const journal=await openJournalAwareSession();
    vi.spyOn(journal,'save').mockRejectedValueOnce(new Error('publication failed'));
    let current=state('before');
    const before=current,after=state('after');
    await expect(commitDurableStateTransaction({
      command:command(),label:'Partial rollback',before,after,readCurrentState:()=>current,
      apply:()=>{current=after;},rollback:()=>{current=state('partial');throw new Error('rollback failed');},
    })).rejects.toThrow('Partial edit retained');
    const undo=useHistoryStore.getState().peekUndo();
    expect(undo?.after.annotations[0].data.text).toBe('partial');
    const manifest=await resolveHistoryJournalStore(journal.id)?.load('history-state');
    expect(manifest?.activeTransactionId).toBe(undo?.id);
    expect(manifest?.entries.at(-1)?.nativeMutations).toBeUndefined();
  });

  it('retains an applied production edit on journal failure and flushes the recovered history on the next edit', async () => {
    const journal = await openJournalAwareSession();
    vi.spyOn(journal, 'save').mockRejectedValueOnce(new Error('journal write failed'));
    let value = 'before';
    const edit = (before: string, after: string) => ({
      command: command(), label: 'Recover edit', before: state(before), after: state(after),
      recoverJournalWrite: true,
      apply: () => { value = after; useSessionStore.getState().setDirty(true); },
      rollback: () => { value = before; },
    });
    await expect(commitDurableStateTransaction(edit('before', 'after'))).resolves.toBe(true);
    expect(value).toBe('after');
    expect(hasVolatileHistory(journal.id, 'history-state')).toBe(true);
    expect((await journal.load('history-state'))?.entries).toHaveLength(0);
    expect((await resolveHistoryJournalStore(journal.id)?.load('history-state'))?.entries).toHaveLength(1);
    await expect(commitDurableStateTransaction(edit('after', 'later'))).resolves.toBe(true);
    expect(value).toBe('later');
    expect(hasVolatileHistory(journal.id, 'history-state')).toBe(false);
    expect((await journal.load('history-state'))?.entries).toHaveLength(2);
  });

  it('retains edits after a transient primary read failure using the exact last confirmed cursor',async()=>{
    const journal=await openJournalAwareSession();
    let value='before';
    const edit=(before:string,after:string)=>({
      command:command(),label:'Recover read',before:state(before),after:state(after),
      recoverJournalWrite:true,apply:()=>{value=after;},rollback:()=>{value=before;},
    });
    await expect(commitDurableStateTransaction(edit('before','first'))).resolves.toBe(true);
    vi.spyOn(journal,'load').mockRejectedValueOnce(new Error('journal read unavailable'));
    await expect(commitDurableStateTransaction(edit('first','second'))).resolves.toBe(true);
    expect(value).toBe('second');
    expect(hasVolatileHistory(journal.id,'history-state')).toBe(true);
    expect((await journal.load('history-state'))?.entries).toHaveLength(1);
    await expect(commitDurableStateTransaction(edit('second','third'))).resolves.toBe(true);
    expect((await journal.load('history-state'))?.entries).toHaveLength(3);
    expect(hasVolatileHistory(journal.id,'history-state')).toBe(false);
  });

  it('evaluates queued lazy mutation factories against sequential committed state', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'sha256:one',
      fileName: 'fixture.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    let value = 0;
    const observedBefore: number[] = [];

    const queueMutation = () =>
      commitDurableStateMutation(() => {
        const beforeValue = value;
        observedBefore.push(beforeValue);
        const afterValue = beforeValue + 1;

        return {
          command: command(),
          label: `Increment to ${afterValue}`,
          before: state(String(beforeValue)),
          after: state(String(afterValue)),
          apply: () => {
            value = afterValue;
          },
          rollback: () => {
            value = beforeValue;
          },
        };
      });

    const first = queueMutation();
    const second = queueMutation();

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);

    expect(observedBefore).toEqual([0, 1]);
    expect(value).toBe(2);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(2);
  });

  it('does not apply anything when a lazy mutation factory throws', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'sha256:one',
      fileName: 'fixture.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    await expect(
      commitDurableStateMutation(() => {
        throw new Error('factory failed');
      }),
    ).rejects.toThrow(/factory failed/);

    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(0);
  });

  it('retains legacy no-journal behavior through the coordinator', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'sha256:one',
      fileName: 'fixture.pdf',
      bytes: Uint8Array.from([1]),
      pageCount: 1,
    });

    let applied = false;
    await expect(
      commitDurableStateTransaction({
        command: command(),
        label: 'Legacy state edit',
        before: state('before'),
        after: state('after'),
        apply: () => {
          applied = true;
        },
        rollback: () => {
          applied = false;
        },
      }),
    ).resolves.toBe(true);

    expect(applied).toBe(true);
    expect(
      useHistoryStore.getState().undoStack,
    ).toHaveLength(1);
  });

  it('rejects a factory queued before reopening the same bytes, before deriving state', async () => {
    const open = () => useSessionStore.getState().openDocument({
      documentKey: 'sha256:one', fileName: 'same.pdf',
      bytes: Uint8Array.from([1]), pageCount: 1,
    });
    open();
    let release!: () => void;
    const blocker = enqueueDocumentOperation(() => new Promise<void>(resolve => { release = resolve; }));
    await Promise.resolve();
    const factory = vi.fn(() => null);
    const pending = commitDurableStateMutation(factory);
    const result = expect(pending).rejects.toBeInstanceOf(StaleDurableStateMutationError);
    open();
    release();
    await blocker;
    await result;
    expect(factory).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('rejects an async factory after a document switch without applying', async () => {
    await openJournalAwareSession();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const apply = vi.fn();
    const factory = vi.fn(async () => {
      await barrier;
      return { command: command(), label: 'Stale', before: state(''), after: state('after'), apply, rollback: vi.fn() };
    });
    const pending = commitDurableStateMutation(factory);
    const result = expect(pending).rejects.toBeInstanceOf(StaleDurableStateMutationError);
    await Promise.resolve();
    expect(factory).toHaveBeenCalledOnce();
    useSessionStore.getState().openDocument({ documentKey: 'sha256:two', fileName: 'B.pdf', bytes: Uint8Array.from([2]), pageCount: 1 });
    release();
    await result;
    expect(apply).not.toHaveBeenCalled();
    expect(useSessionStore.getState().documentKey).toBe('sha256:two');
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('does not restore old session or rollback old state after a late journal failure', async () => {
    const journal = await openJournalAwareSession();
    let rejectSave!: (error: Error) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    vi.spyOn(journal, 'save').mockImplementationOnce(() => {
      signalStarted();
      return new Promise<void>((_, reject) => { rejectSave = reject; });
    });
    const rollback = vi.fn();
    const pending = commitDurableStateTransaction({
      command: command(), label: 'A', before: state(''), after: state('after'),
      apply: () => useSessionStore.getState().setDirty(true), rollback,
    });
    const result = expect(pending).rejects.toBeInstanceOf(StaleDurableStateMutationError);
    await started;
    useSessionStore.getState().openDocument({ documentKey: 'sha256:two', fileName: 'B.pdf', bytes: Uint8Array.from([2]), pageCount: 1 });
    useHistoryStore.getState().clear();
    rejectSave(new Error('late A write failure'));
    await result;
    expect(rollback).not.toHaveBeenCalled();
    expect(useSessionStore.getState().documentKey).toBe('sha256:two');
    expect(useSessionStore.getState().isDirty).toBe(false);
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });
});
