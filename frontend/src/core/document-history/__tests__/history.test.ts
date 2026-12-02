import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAnnotationStore } from '../../annotations/store';
import { applyPageScaleCalibration } from '../../annotations/scaleController';
import {
  materializePdfCommand,
  type PdfCommand,
} from '../../commands/types';
import { useSessionStore } from '../../session/store';
import { useHistoryStore } from '../store';
import { applyRedo, applyUndo } from '../transactions';
import type { HistoryState } from '../types';

const persistenceMocks = vi.hoisted(() => ({
  saveAnnotations: vi.fn(),
}));

vi.mock('../../annotations/persistence', () => ({
  saveAnnotations: persistenceMocks.saveAnnotations,
}));

function command(): PdfCommand {
  return materializePdfCommand(
    {
      type: 'ROTATE_PAGES',
      payload: {
        pageIndices: [0],
        angle: 90,
      },
    },
    'toolbar',
    'test',
    {
      id: 'rotate-1',
      createdAt: '2026-09-18T00:00:00.000Z',
    },
  );
}

function historyState(
  bytes: Uint8Array,
  documentKey: string,
  pageCount = 1,
): HistoryState {
  return {
    bytes,
    pageCount,
    pageGraph: {
      pages: Array.from({ length: pageCount }, (_, index) => ({
        pageId: `${documentKey}::stable::${index + 1}`,
        documentKey,
        originalPageNumber: index + 1,
        currentIndex: index,
        width: 595,
        height: 842,
        rotation: 0 as const,
      })),
    },
    documentKey,
    selectedPageIds: [`${documentKey}::stable::1`],
    selectedPages: [1],
    currentPageId: `${documentKey}::stable::1`,
    currentPage: 1,
    annotations: [],
  };
}

describe('Document History', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistenceMocks.saveAnnotations.mockResolvedValue(undefined);
    useHistoryStore.getState().clear();
    useAnnotationStore.getState().setAnnotations([]);
    useAnnotationStore.setState({ nativeDeletionTombstones: [] });
  });

  it('pushes, undoes, and redoes canonical transactions in the store', () => {
    const store = useHistoryStore.getState();

    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(false);

    store.push({
      id: '1',
      command: command(),
      label: 'Rotate page',
      timestamp: 0,
      before: historyState(new Uint8Array([0]), 'before'),
      after: historyState(new Uint8Array([1]), 'after'),
    });

    expect(useHistoryStore.getState().canUndo()).toBe(true);

    const undoTx = store.undo();
    expect(undoTx?.id).toBe('1');
    expect(useHistoryStore.getState().canUndo()).toBe(false);
    expect(useHistoryStore.getState().canRedo()).toBe(true);

    const redoTx = store.redo();
    expect(redoTx?.id).toBe('1');
    expect(useHistoryStore.getState().canUndo()).toBe(true);
    expect(useHistoryStore.getState().canRedo()).toBe(false);
  });

  it('cannot use Undo or Redo to replace the model during native annotation import', async () => {
    const integrity = useAnnotationStore.getState().nativeIntegrity;
    const before = historyState(new Uint8Array([0]), 'before');
    const after = historyState(new Uint8Array([1]), 'after');
    useSessionStore.getState().openDocument({
      documentKey: 'after', fileName: 'test.pdf', bytes: after.bytes!, pageCount: 1,
    });
    useHistoryStore.getState().push({
      id: '1', command: command(), label: 'Rotate page', timestamp: 0, before, after,
    });
    try {
      useAnnotationStore.setState({ nativeIntegrity: { status: 'LOADING', documentKey: 'after' } });
      expect(await applyUndo()).toBe(false);
      expect(useSessionStore.getState().documentKey).toBe('after');
      expect(useHistoryStore.getState().canUndo()).toBe(true);
      expect(persistenceMocks.saveAnnotations).not.toHaveBeenCalled();

      useAnnotationStore.setState({ nativeIntegrity: { status: 'COMPLETE', documentKey: 'after' } });
      expect(await applyUndo()).toBe(true);
      useAnnotationStore.setState({ nativeIntegrity: { status: 'LOADING', documentKey: 'before' } });
      expect(await applyRedo()).toBe(false);
      expect(useSessionStore.getState().documentKey).toBe('before');
      expect(useHistoryStore.getState().canRedo()).toBe(true);
    } finally {
      useAnnotationStore.setState({ nativeIntegrity: integrity });
    }
  });

  it('applies, undoes, and redoes scale calibration together with sheet geometry', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'scale-history',
      fileName: 'scale.pdf',
      bytes: new Uint8Array([1, 2, 3]),
      pageCount: 1,
    });
    const original = { scaleRatio: 100, unit: 'mm', precision: 0 } as const;
    const next = { scaleRatio: 200, unit: 'cm', precision: 2 } as const;
    useAnnotationStore.getState().setPageCalibration(1, original);
    useAnnotationStore.getState().setAnnotations([{
      id: 'scale-run',
      pageNumber: 1,
      type: 'perimeter-takeoff',
      rect: { x: 0, y: 0, width: 72, height: 4 },
      data: { points: [0, 0, 72, 0], coordinateSpace: 'page', isPipeRun: true },
      createdAt: 1,
      updatedAt: 1,
    }]);

    await applyPageScaleCalibration(1, next, 'page', { rescaleGeometry: true, anchorMode: 'origin' });
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect(useAnnotationStore.getState().annotations[0].data.points).toEqual([0, 0, 36, 0]);
    expect(useAnnotationStore.getState().pageCalibrations[1]).toEqual(next);

    await expect(applyUndo()).resolves.toBe(true);
    expect(useAnnotationStore.getState().annotations[0].data.points).toEqual([0, 0, 72, 0]);
    expect(useAnnotationStore.getState().pageCalibrations[1]).toEqual(original);

    await expect(applyRedo()).resolves.toBe(true);
    expect(useAnnotationStore.getState().annotations[0].data.points).toEqual([0, 0, 36, 0]);
    expect(useAnnotationStore.getState().pageCalibrations[1]).toEqual(next);
  });

  it('rescales mixed sheet calibrations and preserves fixed native geometry in All Pages mode', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'scale-mixed',
      fileName: 'mixed.pdf',
      bytes: new Uint8Array([1, 2, 3]),
      pageCount: 2,
    });
    const original = { scaleRatio: 100, unit: 'mm', precision: 0 } as const;
    const next = { ...original, scaleRatio: 200 };
    const run = {
      id: 'page-1', pageNumber: 1, type: 'perimeter-takeoff' as const,
      rect: { x: 0, y: 0, width: 72, height: 4 },
      data: { points: [0, 0, 72, 0], coordinateSpace: 'page' as const, isPipeRun: true },
      createdAt: 1, updatedAt: 1,
    };
    useAnnotationStore.getState().setPageCalibration(1, original);
    useAnnotationStore.getState().setAnnotations([
      run,
      { ...run, id: 'page-2', pageNumber: 2, data: { ...run.data, dimensionScale: 50 } },
      { ...run, id: 'fixed', pageNumber: 2, type: 'line', data: { ...run.data, nativeLineIntent: 'geometry' } },
    ]);
    const endpoints = () => useAnnotationStore.getState().annotations.map((item) => item.data.points?.[2]);

    await expect(applyPageScaleCalibration(1, next, 'all', { rescaleGeometry: true, anchorMode: 'origin' })).resolves.toBe(true);
    expect(endpoints()).toEqual([36, 18, 72]);
    expect(useAnnotationStore.getState().pageCalibrations).toEqual({ 1: next, 2: next });
    await expect(applyUndo()).resolves.toBe(true);
    expect(endpoints()).toEqual([72, 72, 72]);
    expect(useAnnotationStore.getState().pageCalibrations).toEqual({ 1: original });
  });

  it('applies undo and redo to session and annotation state', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'after',
      fileName: 'test.pdf',
      bytes: new Uint8Array([4, 5, 6]),
      pageCount: 1,
    });

    useHistoryStore.getState().push({
      id: '2',
      command: command(),
      label: 'Rotate page',
      timestamp: 0,
      before: historyState(new Uint8Array([1, 2, 3]), 'before'),
      after: historyState(new Uint8Array([4, 5, 6]), 'after'),
    });

    await expect(applyUndo()).resolves.toBe(true);
    expect(useSessionStore.getState().workingBytes).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(useSessionStore.getState().documentKey).toBe('before');
    expect(useSessionStore.getState().pageGraph?.pages[0]).toMatchObject({
      pageId: 'before::stable::1',
      documentKey: 'before',
    });
    expect(useSessionStore.getState().selectedPageIds).toEqual(['before::stable::1']);
    expect(useSessionStore.getState().selectedPages).toEqual([1]);
    expect(useSessionStore.getState().viewState.currentPageId).toBe('before::stable::1');
    expect(persistenceMocks.saveAnnotations).toHaveBeenCalledWith('before', [], {
      nativeDeletionTombstones: [],
    });

    await expect(applyRedo()).resolves.toBe(true);
    expect(useSessionStore.getState().workingBytes).toEqual(
      new Uint8Array([4, 5, 6]),
    );
    expect(useSessionStore.getState().documentKey).toBe('after');
    expect(useSessionStore.getState().pageGraph?.pages[0]).toMatchObject({
      pageId: 'after::stable::1',
      documentKey: 'after',
    });
    expect(useSessionStore.getState().selectedPageIds).toEqual(['after::stable::1']);
    expect(useSessionStore.getState().viewState.currentPageId).toBe('after::stable::1');
    expect(persistenceMocks.saveAnnotations).toHaveBeenCalledWith('after', [], {
      nativeDeletionTombstones: [],
    });
  });

  it('replays the original native deletion command on Redo and revokes it on Undo', async () => {
    const revision = 'sha256:source';
    const original = {
      id: 'original',
      type: 'textbox' as const,
      pageNumber: 1,
      rect: { x: 10, y: 20, width: 100, height: 30 },
      data: { nativeSourceRef: '10 0 R', text: 'Retain me' },
      createdAt: 1, updatedAt: 1,
    };
    const tombstone = {
      sourceRevision: revision, sourceRef: '10 0 R',
      sourceName: 'original', pageNumber: 1,
      pageId: `${revision}::stable::1`, commandId: 'user-delete-command-123',
    };
    const before: HistoryState = {
      ...historyState(new Uint8Array([1]), revision),
      annotations: [original], nativeDeletionTombstones: [],
    };
    const after: HistoryState = {
      ...historyState(new Uint8Array([1]), revision),
      annotations: [], nativeDeletionTombstones: [tombstone],
    };
    useSessionStore.getState().openDocument({
      documentKey: revision,
      fileName: 'native-delete.pdf',
      bytes: new Uint8Array([1]), pageCount: 1,
      pageGraph: after.pageGraph!,
    });
    useAnnotationStore.getState().setAnnotations([]);
    useAnnotationStore.setState({ nativeDeletionTombstones: [tombstone] });
    useHistoryStore.getState().push({
      id: 'delete-native-command',
      command: command(), label: 'Delete native annotation', timestamp: 0,
      before, after,
    });

    await expect(applyUndo()).resolves.toBe(true);
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['original']);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
    expect(persistenceMocks.saveAnnotations).toHaveBeenCalledWith(revision, [expect.objectContaining({
      id: 'original',
    })], { nativeDeletionTombstones: [] });

    await expect(applyRedo()).resolves.toBe(true);
    expect(useAnnotationStore.getState().annotations).toEqual([]);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([tombstone]);
    expect(persistenceMocks.saveAnnotations).toHaveBeenCalledWith(revision, [], {
      nativeDeletionTombstones: [tombstone],
    });
  });

  it('does not move the history stack when target persistence fails', async () => {
    useSessionStore.getState().openDocument({
      documentKey: 'after',
      fileName: 'test.pdf',
      bytes: new Uint8Array([4]),
      pageCount: 1,
    });

    useHistoryStore.getState().push({
      id: 'persist-failure',
      command: command(),
      label: 'Rotate page',
      timestamp: 0,
      before: historyState(new Uint8Array([1]), 'before'),
      after: historyState(new Uint8Array([4]), 'after'),
    });

    persistenceMocks.saveAnnotations.mockRejectedValueOnce(
      new Error('IndexedDB unavailable'),
    );

    await expect(applyUndo()).rejects.toThrow('IndexedDB unavailable');
    expect(useHistoryStore.getState().canUndo()).toBe(true);
    expect(useHistoryStore.getState().canRedo()).toBe(false);
    expect(useSessionStore.getState().documentKey).toBe('after');
  });

  it('returns false when undo and redo stacks are empty', async () => {
    await expect(applyUndo()).resolves.toBe(false);
    await expect(applyRedo()).resolves.toBe(false);
  });

  it('supports peek helpers for undo and redo stacks', () => {
    useHistoryStore.getState().push({
      id: 'peek-1',
      command: command(),
      label: 'Rotate page',
      timestamp: 0,
      before: historyState(new Uint8Array([1]), 'before'),
      after: historyState(new Uint8Array([2]), 'after'),
    });

    expect(useHistoryStore.getState().peekUndo()?.id).toBe('peek-1');
    expect(useHistoryStore.getState().peekRedo()).toBeNull();
    useHistoryStore.getState().undo();
    expect(useHistoryStore.getState().peekRedo()?.id).toBe('peek-1');
  });
});
