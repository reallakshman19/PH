import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfAnnotation } from '@/core/annotations/types';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  verified: vi.fn(),
}));

vi.mock('@/core/annotations/persistence', () => ({
  loadAnnotationSnapshotOrNull: mocks.load,
  saveAnnotations: mocks.save,
}));
vi.mock('@/core/pdf-annotations/nativeAnnotationReader', () => ({
  readNativePdfAnnotations: mocks.read,
}));
// Source reconciliation is tested here; issued-history attestation and its
// adversarial before/after replay have their own nativeWriteEvidence tests.
vi.mock('@/core/annotations/nativeWriteEvidence', () => ({
  verifiedNativeWriteEvidence: mocks.verified,
}));

import { useAnnotationPersistence } from './useAnnotationPersistence';

const bytes = new Uint8Array([10, 20, 30]);
const documentKey = 'sha256:engineering-markup';

const native = (id: string, ref: string, pageNumber = 1): PdfAnnotation => ({
  id,
  type: 'textbox',
  pageNumber,
  rect: { x: 10, y: 20, width: 80, height: 20 },
  data: {
    text: id,
    nativeSourceRef: ref,
    nativeInterop: { fidelityClass: 'NATIVE_PRESERVED_READ_ONLY', reason: 'RICH_TEXT', richText: true },
  },
  createdAt: 1,
  updatedAt: 1,
});

const key = (annotation: PdfAnnotation) => JSON.stringify([
  annotation.pageNumber, annotation.data.nativeSourceRef ?? annotation.id,
]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const pending = new Promise<T>((done) => { resolve = done; });
  return { pending, resolve };
}

const earlyNote = (): PdfAnnotation => ({
  id: 'early-note', type: 'comment', pageNumber: 1,
  rect: { x: 20, y: 40, width: 20, height: 20 },
  data: { text: 'Do not lose this note' }, createdAt: 1, updatedAt: 1,
});

function openHook(confirmRecovery: (count: number, signal: AbortSignal) => Promise<boolean> = async () => true) {
  return renderHook(() => useAnnotationPersistence({
    documentKey,
    workingBytes: bytes,
    annotations: useAnnotationStore.getState().annotations,
    setAnnotations: useAnnotationStore.getState().setAnnotations,
    confirmRecovery, setRestoredCount: vi.fn(),
  }));
}

describe('native PDF annotation source coverage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ documentKey, workingBytes: bytes });
    useAnnotationStore.setState({
      annotations: [], hydratedDocumentKey: null,
      nativeIntegrity: { status: 'LOADING', documentKey: null },
      nativeDeletionTombstones: [],
    });
    mocks.save.mockResolvedValue(undefined);
    mocks.verified.mockResolvedValue({ verifiedCommandIds: [], verifiedEditFields: [] });
    useToastStore.setState({ toasts: [] });
  });

  afterEach(() => {
    useSessionStore.getState().clearDocument();
  });

  it.each([false, true])('compares imported review content, not generated timestamps (edited reply: %s)', async (edited) => {
    const review = (time: number, content: string) => ({
      author: 'Reviewer', status: 'open' as const, createdAt: time, updatedAt: time,
      replies: [{ id: 'reply-1', author: 'Reviewer', content, createdAt: time }],
    });
    const saved = native('imported-note', '10 0 R');
    saved.data.review = review(200, 'Original reply');
    const cached = { ...saved, data: { ...saved.data, review: review(100, edited ? 'Edited reply' : 'Original reply') } };
    mocks.load.mockResolvedValue({ annotations: [cached], nativeSourceKeys: [key(saved)] });
    mocks.read.mockResolvedValue({ annotations: [saved] });
    const confirm = vi.fn(async () => false);
    openHook(confirm);
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(confirm).toHaveBeenCalledTimes(edited ? 1 : 0);
    expect(useAnnotationStore.getState().annotations[0].data.review?.replies[0].content).toBe('Original reply');
  });


  it('requires consent even for a verified deletion and keeps the source on decline', async () => {
    const saved = native('saved-note', '10 0 R');
    const deletion = {
      sourceRevision: documentKey, sourceRef: '10 0 R', sourceName: saved.id,
      pageNumber: 1, pageId: 'page-original', commandId: 'explicit-delete',
    };
    useSessionStore.setState({ pageGraph: { pages: [
      { pageId: deletion.pageId, documentKey, originalPageNumber: 1, currentIndex: 0,
        width: 300, height: 400, rotation: 0 },
    ] } });
    mocks.load.mockResolvedValue({ annotations: [], nativeSourceKeys: [key(saved)],
      nativeDeletionTombstones: [deletion], updatedAt: 100 });
    mocks.read.mockResolvedValue({ annotations: [saved] });
    mocks.verified.mockResolvedValue({ verifiedCommandIds: [deletion.commandId], verifiedEditFields: [] });
    const decision = deferred<boolean>();
    const confirm = vi.fn(() => decision.pending);
    openHook(confirm);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(1, expect.any(AbortSignal)));
    expect(mocks.save).not.toHaveBeenCalled();
    expect(useAnnotationStore.getState().hydratedDocumentKey).toBeNull();
    await act(async () => { decision.resolve(false); });
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations.map(item => item.id)).toEqual([saved.id]);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
    expect(useSessionStore.getState().isDirty).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('aborts the decision on a document switch and ignores a late confirmation', async () => {
    mocks.load.mockResolvedValueOnce({ annotations: [earlyNote()], nativeSourceKeys: null }).mockResolvedValue(null);
    mocks.read.mockResolvedValueOnce({ annotations: [] })
      .mockResolvedValue({ annotations: [native('different-pdf', '30 0 R')] });
    const oldDecision = deferred<boolean>();
    const confirm = vi.fn<(count: number, signal: AbortSignal) => Promise<boolean>>(() => oldDecision.pending);
    renderHook(() => {
      const activeKey = useSessionStore(state => state.documentKey);
      const activeBytes = useSessionStore(state => state.workingBytes);
      useAnnotationPersistence({
        documentKey: activeKey, workingBytes: activeBytes, confirmRecovery: confirm,
        annotations: useAnnotationStore.getState().annotations,
        setAnnotations: useAnnotationStore.getState().setAnnotations,
        setRestoredCount: vi.fn(),
      });
    });
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const signal = confirm.mock.calls[0][1];
    act(() => useSessionStore.setState({ documentKey: 'sha256:different', workingBytes: new Uint8Array([20, 10]) }));
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe('sha256:different'));
    expect(signal.aborted).toBe(true);
    await act(async () => { oldDecision.resolve(true); });
    expect(useAnnotationStore.getState().annotations.map(item => item.id)).toEqual(['different-pdf']);
    expect(useSessionStore.getState().isDirty).toBe(false);
  });


  it('rejects early placement without poisoning the native import or dirtying the PDF', async () => {
    const source = native('source-note', '10 0 R');
    const read = deferred<{ annotations: PdfAnnotation[] }>();
    mocks.load.mockResolvedValue(null);
    mocks.read.mockReturnValue(read.pending);
    openHook();
    await waitFor(() => expect(mocks.read).toHaveBeenCalled());

    await act(async () => { await useAnnotationStore.getState().addAnnotation(earlyNote()); });
    expect(useAnnotationStore.getState().annotations).toEqual([]);
    expect(useSessionStore.getState().isDirty).toBe(false);
    await act(async () => { read.resolve({ annotations: [source] }); });
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    await act(async () => { await useAnnotationStore.getState().addAnnotation(earlyNote()); });
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['source-note', 'early-note']);
  });

  it.each([false, true])('protects the model while recovered history is pending (external replacement: %s)', async (external) => {
    useSessionStore.setState({
      pageGraph: { pages: [
        { pageId: 'page-original', documentKey, originalPageNumber: 1, currentIndex: 0,
          width: 300, height: 400, rotation: 0 },
      ] },
    });
    const source = native('a', '10 0 R');
    const removed = native('b', '11 0 R');
    const tombstone = { sourceRevision: documentKey, sourceRef: '11 0 R', sourceName: 'b',
      pageNumber: 1, pageId: 'page-original', commandId: 'explicit-delete' };
    mocks.load.mockResolvedValue({ annotations: [source], nativeDeletionTombstones: [tombstone] });
    mocks.read.mockResolvedValue({ annotations: [source, removed] });
    const verification = deferred<{ verifiedCommandIds: string[]; verifiedEditFields: [] }>();
    mocks.verified.mockReturnValue(verification.pending);
    openHook();
    await waitFor(() => expect(mocks.verified).toHaveBeenCalled());

    if (external) {
      // Internal restore paths can replace the model without going through
      // the user-mutation guard. Do not silently overwrite such a snapshot.
      act(() => useAnnotationStore.getState().setAnnotations([earlyNote()]));
    } else {
      await act(async () => { await useAnnotationStore.getState().addAnnotation(earlyNote()); });
      expect(useAnnotationStore.getState().annotations).toEqual([]);
    }

    await act(async () => {
      verification.resolve({ verifiedCommandIds: [tombstone.commandId], verifiedEditFields: [] });
    });
    const state = useAnnotationStore.getState();
    if (external) {
      expect(state.nativeIntegrity.status).toBe('FAILED');
      expect(state.annotations.map((item) => item.id)).toEqual(['early-note']);
      expect(mocks.save).not.toHaveBeenCalled();
    } else {
      expect(state.nativeIntegrity.status).toBe('COMPLETE');
      expect(state.annotations.map((item) => item.id)).toEqual(['a']);
      expect(state.nativeDeletionTombstones).toEqual([tombstone]);
    }
  });

  it('does not let an older import overwrite a reopen of the same file and bytes', async () => {
    const old = deferred<{ annotations: PdfAnnotation[] }>();
    const newer = deferred<{ annotations: PdfAnnotation[] }>();
    mocks.load.mockResolvedValue(null);
    mocks.read.mockReturnValueOnce(old.pending).mockReturnValueOnce(newer.pending);
    const reopen = () => useSessionStore.getState().openDocument({
      documentKey, fileName: 'reopened.pdf', bytes, pageCount: 1,
    });
    reopen();
    openHook();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    act(reopen);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    await act(async () => { newer.resolve({ annotations: [native('current', '10 0 R')] }); });
    await act(async () => { old.resolve({ annotations: [native('stale', '11 0 R')] }); });
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['current']);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it('publishes COMPLETE only after normalizing native geometry in the rotated page viewport', async () => {
    const annotation = native('normalized-before-print', '10 0 R');
    useSessionStore.setState({ pageGraph: { pages: [
      { pageId: 'page-1', documentKey, originalPageNumber: 1, currentIndex: 0,
        width: 400, height: 800, rotation: 90 },
    ] } });
    mocks.load.mockResolvedValue(null);
    mocks.read.mockResolvedValue({ annotations: [annotation] });
    const observed = vi.fn();
    const unsubscribe = useAnnotationStore.subscribe((state) => {
      if (state.nativeIntegrity.status === 'COMPLETE') observed(state.annotations[0].data);
    });
    const { unmount } = openHook();
    try {
      await waitFor(() => expect(observed).toHaveBeenCalledWith(expect.objectContaining({
        geometryVersion: 2,
        normalizedGeometry: expect.objectContaining({ rect: expect.objectContaining({ x: 10 / 800, y: 20 / 400 }) }),
      })));
    } finally {
      unmount();
      unsubscribe();
    }
  });

  it('still imports PDF-native annotations when IndexedDB recovery is unavailable', async () => {
    const a = native('source-only', '10 0 R');
    mocks.load.mockRejectedValue(new Error('IndexedDB blocked'));
    mocks.read.mockResolvedValue({ annotations: [a] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations).toEqual([a]);
    expect(useAnnotationStore.getState().nativeIntegrity).toMatchObject({
      status: 'INCOMPLETE', cacheState: 'UNAVAILABLE',
    });
    unmount();
  });

  it('alerts the user instead of silently pretending a failed import was flattened', async () => {
    mocks.load.mockResolvedValue(null);
    mocks.read.mockRejectedValue(new Error('Bad source annotation graph'));

    const { unmount } = openHook();
    await waitFor(() => expect(useToastStore.getState().toasts.some((toast) =>
      toast.title === 'Native annotations unavailable')).toBe(true));
    expect(useAnnotationStore.getState().hydratedDocumentKey).toBeNull();
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('FAILED');
    unmount();
  });

  it('recovers all source annotations omitted by an incomplete legacy sidecar', async () => {
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    const c = native('c', '12 0 R');
    const local: PdfAnnotation = { ...native('local', '99 0 R'), data: { text: 'New overlay' } };
    mocks.load.mockResolvedValue({ annotations: [a, local], nativeSourceKeys: null });
    mocks.read.mockResolvedValue({ annotations: [a, b, c] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));

    const hydrated = useAnnotationStore.getState().annotations;
    expect(hydrated.map((item) => item.id)).toEqual(['a', 'local', 'b', 'c']);
    expect(hydrated.find((item) => item.id === 'b')?.data.nativeSourceRef).toBe('11 0 R');
    expect(hydrated.find((item) => item.id === 'b')?.data.nativeInterop?.richText).toBe(true);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(
      documentKey,
      expect.arrayContaining([b, c]),
      { nativeSourceKeys: [key(a), key(b), key(c)], nativeDeletionTombstones: [] },
    ));
    unmount();
  });

  it('recovers missing native entries even if a legacy sidecar knew their IDs', async () => {
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    mocks.load.mockResolvedValue({
      annotations: [a],
      nativeSourceKeys: [key(a), key(b)],
    });
    mocks.read.mockResolvedValue({ annotations: [a, b] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));

    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['a', 'b']);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    unmount();
  });

  it('honors a matching explicit deletion tombstone and preserves the command after refresh', async () => {
    useSessionStore.setState({
      pageGraph: {
        pages: [{
          pageId: 'page-original', documentKey,
          originalPageNumber: 1, currentIndex: 0,
          width: 300, height: 400, rotation: 0,
        }],
      },
    });
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    const tombstone = {
      sourceRevision: documentKey,
      sourceRef: '11 0 R', sourceName: 'b',
      pageNumber: 1, pageId: 'page-original',
      commandId: 'explicit-user-delete',
    };
    mocks.load.mockResolvedValue({
      annotations: [a],
      nativeSourceKeys: [key(a), key(b)],
      nativeDeletionTombstones: [tombstone],
    });
    mocks.read.mockResolvedValue({ annotations: [a, b] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const state = useAnnotationStore.getState();
    expect(state.annotations.map((item) => item.id)).toEqual(['a']);
    expect(state.nativeDeletionTombstones).toEqual([tombstone]);
    expect(state.nativeIntegrity.status).toBe('COMPLETE');
    unmount();
  });

  it('restores a native source root and blocks Save when a plausible deletion has no issued history', async () => {
    useSessionStore.setState({
      pageGraph: {
        pages: [{
          pageId: 'page-original', documentKey,
          originalPageNumber: 1, currentIndex: 0,
          width: 300, height: 400, rotation: 0,
        }],
      },
    });
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    mocks.load.mockResolvedValue({
      annotations: [a],
      nativeSourceKeys: [key(a), key(b)],
      nativeDeletionTombstones: [{
        sourceRevision: documentKey, sourceRef: '11 0 R', sourceName: 'b',
        pageNumber: 1, pageId: 'page-original', commandId: 'forged-or-lost-command',
      }],
    });
    mocks.read.mockResolvedValue({ annotations: [a, b] });
    mocks.verified.mockRejectedValue(new Error('No matching issued history event'));
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['a', 'b']);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    expect(mocks.save).not.toHaveBeenCalled();
    unmount();
  });

  it('revokes a stale deletion command when Undo restored the native cache entry', async () => {
    useSessionStore.setState({
      pageGraph: {
        pages: [{
          pageId: 'page-original', documentKey,
          originalPageNumber: 1, currentIndex: 0,
          width: 300, height: 400, rotation: 0,
        }],
      },
    });
    const source = native('restored-source', '11 0 R');
    const staleCommand = {
      sourceRevision: documentKey,
      sourceRef: '11 0 R',
      sourceName: 'restored-source',
      pageNumber: 1,
      pageId: 'page-original',
      commandId: 'old-delete-before-undo',
    };
    mocks.load.mockResolvedValue({
      annotations: [source],
      nativeSourceKeys: [key(source)],
      nativeDeletionTombstones: [staleCommand],
    });
    mocks.read.mockResolvedValue({ annotations: [source] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['restored-source']);
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(
      documentKey,
      expect.arrayContaining([expect.objectContaining({ id: 'restored-source' })]),
      expect.objectContaining({ nativeDeletionTombstones: [] }),
    ));
    unmount();
  });

  it('restores the source and blocks native Save on a stale deletion command', async () => {
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    mocks.load.mockResolvedValue({
      annotations: [a],
      nativeSourceKeys: [key(a), key(b)],
      nativeDeletionTombstones: [{
        sourceRevision: 'sha256:wrong-revision',
        sourceRef: '11 0 R', sourceName: 'b',
        pageNumber: 1, pageId: 'stale-page',
        commandId: 'explicit-user-delete',
      }],
    });
    mocks.read.mockResolvedValue({ annotations: [a, b] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['a', 'b']);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    expect(useAnnotationStore.getState().nativeDeletionTombstones).toEqual([]);
    unmount();
  });

  it('imports a new native object when the previous baseline did not include it', async () => {
    const a = native('a', '10 0 R');
    const b = native('b', '11 0 R');
    mocks.load.mockResolvedValue({ annotations: [a], nativeSourceKeys: [key(a)] });
    mocks.read.mockResolvedValue({ annotations: [a, b] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));

    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['a', 'b']);
    unmount();
  });

  it('preserves only explicitly edited callout fields across hydration and refresh', async () => {
    const source = {
      ...native('callout', '10 0 R'),
      type: 'callout' as const,
      data: {
        ...native('callout', '10 0 R').data,
        anchor: { x: 12, y: 15 },
        knee: { x: 20, y: 24 },
        leaderStyle: 'elbow' as const,
        text: 'Source text',
      },
    };
    const stored: PdfAnnotation = {
      ...source,
      rect: { ...source.rect, x: 80, y: 95 },
      data: {
        ...source.data,
        text: 'User edited',
        anchor: { x: 35, y: 50 },
        knee: { x: 40, y: 50 },
        nativeEditProvenance: {
          sourceRevision: documentKey,
          sourceRef: '10 0 R',
          commandId: 'edit-command',
          fields: ['rect', 'text', 'anchor', 'knee'],
        },
      },
    };
    mocks.load.mockResolvedValue({
      annotations: [stored], nativeSourceKeys: [key(source)],
      nativeDeletionTombstones: [],
    });
    mocks.verified.mockResolvedValue({
      verifiedCommandIds: [],
      verifiedEditFields: (['rect', 'text', 'anchor', 'knee'] as const).map(field => ({
        pageNumber: 1, sourceRef: '10 0 R', field,
        value: field === 'rect' ? stored.rect : stored.data[field],
      })),
    });
    mocks.read.mockResolvedValue({ annotations: [source] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const recovered = useAnnotationStore.getState().annotations[0];
    expect(recovered.rect).toEqual(stored.rect);
    expect(recovered.data.text).toBe('User edited');
    expect(recovered.data.anchor).toEqual({ x: 35, y: 50 });
    expect(recovered.data.knee).toEqual({ x: 40, y: 50 });
    expect(recovered.data.leaderStyle).toBe('elbow');
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    unmount();
  });

  it('quarantines plausible but unverified rotated callout edits instead of showing them or arming the move guard', async () => {
    const source: PdfAnnotation = {
      ...native('source', '10 0 R'), type: 'callout',
      data: { ...native('source', '10 0 R').data, anchor: { x: 180, y: 220 },
        nativeAppearanceImported: true, nativeAppearanceRef: '10R',
        nativeAppearanceRect: { x: 10, y: 20, width: 180, height: 240 },
        nativeAppearanceBodyRect: { x: 10, y: 20, width: 80, height: 20 } },
    };
    const cached: PdfAnnotation = {
      ...source, rect: { ...source.rect, width: 20, height: 80 },
      data: { ...source.data, rotation: 90, nativeAppearanceDirty: true,
        nativeEditProvenance: { sourceRevision: documentKey, sourceRef: '10 0 R',
          commandId: 'unverified-command', fields: ['rect', 'rotation'] } },
    };
    mocks.load.mockResolvedValue({ annotations: [cached] });
    mocks.read.mockResolvedValue({ annotations: [source] });
    mocks.verified.mockRejectedValue(new Error('No issued history'));
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const restored = useAnnotationStore.getState().annotations[0];
    expect(restored.rect).toEqual(source.rect);
    expect(restored.data).toMatchObject({ nativeAppearanceImported: true, nativeAppearanceRef: '10R' });
    expect(restored.data.rotation).toBeUndefined();
    expect(restored.data.nativeAppearanceDirty).toBeUndefined();
    expect(restored.data.nativeEditProvenance).toBeUndefined();
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    expect(mocks.save).not.toHaveBeenCalled();
    unmount();
  });

  it('does not display an unmatched cached original as a duplicate overlay', async () => {
    const source = native('actual-source', '10 0 R');
    const orphan = native('foreign-cached-object', '99 0 R');
    mocks.load.mockResolvedValue({ annotations: [orphan] });
    mocks.read.mockResolvedValue({ annotations: [source] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().annotations).toEqual([source]);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    expect(mocks.save).not.toHaveBeenCalled();
    unmount();
  });

  it('drops stale no-op edit flags from an editable PDF already containing the same source values', async () => {
    const source = native('source', '10 0 R');
    const cached: PdfAnnotation = { ...source, data: { ...source.data, nativeAppearanceDirty: true,
      nativeEditProvenance: { sourceRevision: documentKey, sourceRef: '10 0 R',
        commandId: 'already-written', fields: ['rect', 'text'] } } };
    mocks.load.mockResolvedValue({ annotations: [cached] });
    mocks.read.mockResolvedValue({ annotations: [source] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const restored = useAnnotationStore.getState().annotations[0];
    expect(restored.data.nativeEditProvenance).toBeUndefined();
    expect(restored.data.nativeAppearanceDirty).toBeUndefined();
    expect(mocks.verified).not.toHaveBeenCalled();
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    unmount();
  });

  it('rejects stale edit provenance and restores the authoritative PDF values', async () => {
    const source = native('source', '10 0 R');
    const stored: PdfAnnotation = {
      ...source,
      rect: { ...source.rect, x: 90 },
      data: {
        ...source.data,
        text: 'Cache data',
        nativeEditProvenance: {
          sourceRevision: 'sha256:wrong-source',
          sourceRef: '10 0 R', commandId: 'edit',
          fields: ['text', 'rect'],
        },
      },
    };
    mocks.load.mockResolvedValue({ annotations: [stored] });
    mocks.read.mockResolvedValue({ annotations: [source] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const result = useAnnotationStore.getState().annotations[0];
    expect(result.rect).toEqual(source.rect);
    expect(result.data.text).toBe(source.data.text);
    expect(result.data.nativeEditProvenance).toBeUndefined();
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    expect(mocks.save).not.toHaveBeenCalled();
    unmount();
  });

  it('restores source callout shelf and branch settings from a legacy snapshot without blocking Save', async () => {
    const root = native('source-callout', '10 0 R');
    const a: PdfAnnotation = {
      ...root, type: 'callout',
      data: {
        ...root.data,
        shelfStyle: 'underline', leaders: [{ id: 'source', anchor: { x: 1, y: 2 } }],
      },
    };
    const recovered: PdfAnnotation = {
      ...a, data: { ...a.data, shelfStyle: 'midpoint', shelfLength: 72, leaders: [{ id: 'stale', anchor: { x: 95, y: 93 } }] },
    };
    mocks.load.mockResolvedValue({ annotations: [recovered], nativeSourceKeys: null });
    mocks.read.mockResolvedValue({ annotations: [a] });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const state = useAnnotationStore.getState();
    expect(state.nativeIntegrity.status).toBe('COMPLETE');
    expect(state.annotations[0].data.shelfStyle).toBe('underline');
    expect(state.annotations[0].data.shelfLength).toBeUndefined();
    expect(state.annotations[0].data.leaders).toEqual(a.data.leaders);
    unmount();
  });

  it('marks supported parser omissions INCOMPLETE instead of allowing Save', async () => {
    const a = native('a', '10 0 R');
    mocks.load.mockResolvedValue(null);
    mocks.read.mockResolvedValue({
      annotations: [a],
      sourceRoots: [
        { pageNumber: 1, sourceRef: '10 0 R', subtype: 'Text', visible: true,
          supported: true, hasAppearance: true, parsedId: 'a' },
        { pageNumber: 1, sourceRef: '11 0 R', subtype: 'FreeText', visible: true,
          supported: true, hasAppearance: true },
      ],
    });
    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('INCOMPLETE');
    unmount();
  });

  it('keeps the native source when the sidecar contains only a copy of it', async () => {
    const a = native('native-original', '10 0 R');
    const copy: PdfAnnotation = {
      ...native('copied-overlay', '10 0 R', 2),
      data: {
        text: 'Copied overlay',
        nativeCopySource: { pageNumber: 1, nativeName: a.id },
      },
    };
    mocks.load.mockResolvedValue({ annotations: [copy], nativeSourceKeys: null });
    mocks.read.mockResolvedValue({ annotations: [a] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));

    expect(useAnnotationStore.getState().annotations.map((item) => item.id)).toEqual(['copied-overlay', 'native-original']);
    unmount();
  });

  it('retains pasted native stamp geometry and content when its original is re-imported', async () => {
    const original: PdfAnnotation = {
      ...native('source-stamp', '10 0 R'),
      type: 'stamp',
      rect: { x: 100, y: 262, width: 120, height: 30 },
    };
    const copy: PdfAnnotation = {
      ...native('copied-stamp', '10 0 R', 2),
      type: 'stamp',
      rect: { x: 118, y: 280, width: 120, height: 30 },
      data: {
        text: 'User-owned copy',
        nativeCopySource: { pageNumber: 1, nativeName: 'source-stamp' },
      },
    };
    mocks.load.mockResolvedValue({ annotations: [copy] });
    mocks.read.mockResolvedValue({ annotations: [original] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const restored = useAnnotationStore.getState().annotations.find((item) => item.id === 'copied-stamp');
    expect(restored?.rect).toEqual(copy.rect);
    expect(restored?.data.text).toBe('User-owned copy');
    expect(restored?.data.nativeCopySource).toEqual(copy.data.nativeCopySource);
    expect(useAnnotationStore.getState().nativeIntegrity.status).toBe('COMPLETE');
    unmount();
  });

  it('does not overwrite copied callout leader geometry with its source /CL', async () => {
    const original: PdfAnnotation = {
      ...native('original-callout', '21 0 R'),
      type: 'callout',
      data: {
        text: 'Source',
        nativeSourceRef: '21 0 R',
        anchor: { x: 25, y: 35 },
        knee: { x: 35, y: 35 },
      },
    };
    const copy: PdfAnnotation = {
      ...native('copy-callout', '21 0 R', 2),
      type: 'callout',
      rect: { x: 90, y: 100, width: 80, height: 20 },
      data: {
        text: 'Edited copy',
        nativeCopySource: { pageNumber: 1, nativeName: 'original-callout' },
        anchor: { x: 45, y: 75 },
        knee: { x: 75, y: 75 },
      },
    };
    mocks.load.mockResolvedValue({ annotations: [copy] });
    mocks.read.mockResolvedValue({ annotations: [original] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));
    const recovered = useAnnotationStore.getState().annotations.find((item) => item.id === 'copy-callout')!;
    expect(recovered.rect).toEqual(copy.rect);
    expect(recovered.data.anchor).toEqual(copy.data.anchor);
    expect(recovered.data.knee).toEqual(copy.data.knee);
    expect(recovered.data.text).toBe('Edited copy');
    unmount();
  });

  it('matches a source by native reference even if a saved overlay ID changed', async () => {
    const a = native('original', '10 0 R');
    const stored = { ...a, id: 'renamed-by-sidecar' };
    mocks.load.mockResolvedValue({ annotations: [stored], nativeSourceKeys: null });
    mocks.read.mockResolvedValue({ annotations: [a] });

    const { unmount } = openHook();
    await waitFor(() => expect(useAnnotationStore.getState().hydratedDocumentKey).toBe(documentKey));

    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    expect(useAnnotationStore.getState().annotations[0].id).toBe('renamed-by-sidecar');
    unmount();
  });
});
