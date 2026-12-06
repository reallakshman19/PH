import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfAnnotation } from '@/core/annotations/types';
import { readAnnotationRecoveryDraft, readDisputedAnnotationRecoveryDrafts, writeAnnotationRecoveryDraft, clearSupersededAnnotationDraft } from './annotationRecoveryDraft';

const annotation = (id: string): PdfAnnotation => ({
  id, type: 'comment', pageNumber: 1, rect: { x: 1, y: 2, width: 30, height: 20 },
  data: { text: id }, createdAt: 1, updatedAt: 1,
});
const snapshot = (id: string) => ({ annotations: [annotation(id)], nativeSourceKeys: null, nativeDeletionTombstones: [] });

describe('independent annotation recovery filesystem', () => {
  const files = new Map<string, string>();
  let failClose = false;
  const original = Object.getOwnPropertyDescriptor(navigator, 'storage');

  beforeEach(() => {
    files.clear();
    failClose = false;
    const dir = {
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        if (!files.has(name) && !options?.create) throw new DOMException('Missing', 'NotFoundError');
        if (!files.has(name)) files.set(name, '');
        return {
          getFile: async () => ({ size: files.get(name)!.length, text: async () => files.get(name)! }),
          createWritable: async () => {
            let staged = '';
            return { write: async (value: string) => { staged = value; },
              close: async () => { if (failClose) throw new Error('disk failure'); files.set(name, staged); },
              abort: async () => undefined };
          },
        };
      },
      removeEntry: async (name: string) => { files.delete(name); },
    };
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({
      getDirectoryHandle: async () => dir,
    }) } });
  });
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'storage', original);
    else Reflect.deleteProperty(navigator, 'storage');
    vi.restoreAllMocks();
  });
  it('keeps revision-scoped working and disputed data independently', async () => {
    await writeAnnotationRecoveryDraft('sha256:one', snapshot('old'), true, 'disputed');
    await writeAnnotationRecoveryDraft('sha256:one', snapshot('new'), true);
    await writeAnnotationRecoveryDraft('sha256:one', snapshot('do-not-overwrite'), true, 'disputed');
    expect((await readAnnotationRecoveryDraft('sha256:one'))?.annotations[0].id).toBe('new');
    expect((await readAnnotationRecoveryDraft('sha256:one', 'disputed'))?.annotations[0].id).toBe('old');
    expect(await readAnnotationRecoveryDraft('sha256:two')).toBeNull();
    await writeAnnotationRecoveryDraft('sha256:one',snapshot('do-not-overwrite'),true,'disputed');
    await writeAnnotationRecoveryDraft('sha256:one',snapshot('third'),true,'disputed');
    expect((await readDisputedAnnotationRecoveryDrafts('sha256:one')).map(d=>d.annotations[0].id)).toEqual(['old','do-not-overwrite','third']);
    expect(await readDisputedAnnotationRecoveryDrafts('sha256:two')).toEqual([]);
  });
  it('retains previous disputed claims after a failed archive write', async () => {
    await writeAnnotationRecoveryDraft('doc',snapshot('first'),true,'disputed');
    await writeAnnotationRecoveryDraft('doc',snapshot('second'),true,'disputed');
    failClose = true;
    await expect(writeAnnotationRecoveryDraft('doc',snapshot('third'),true,'disputed')).rejects.toThrow('disk failure');
    expect((await readDisputedAnnotationRecoveryDrafts('doc')).map(d=>d.annotations[0].id)).toEqual(['first','second']);
  });
  it('orders writes and leaves the last committed recovery intact after failed close', async () => {
    await Promise.all([writeAnnotationRecoveryDraft('doc', snapshot('a'), false), writeAnnotationRecoveryDraft('doc', snapshot('b'), false)]);
    failClose = true;
    await expect(writeAnnotationRecoveryDraft('doc', snapshot('c'), false)).rejects.toThrow('disk failure');
    expect((await readAnnotationRecoveryDraft('doc'))?.annotations[0].id).toBe('b');
  });
  it('cleans only an identical confirmed checkpoint, not a distinct or incomplete draft', async () => {
    await writeAnnotationRecoveryDraft('doc', snapshot('a'), false);
    await clearSupersededAnnotationDraft('doc', Date.now()+1000, snapshot('different'));
    expect(await readAnnotationRecoveryDraft('doc')).not.toBeNull();
    await clearSupersededAnnotationDraft('doc', Date.now()+1000, snapshot('a'));
    expect(await readAnnotationRecoveryDraft('doc')).toBeNull();
    await writeAnnotationRecoveryDraft('doc', snapshot('a'), true);
    await clearSupersededAnnotationDraft('doc', Date.now()+1000, snapshot('a'));
    expect(await readAnnotationRecoveryDraft('doc')).not.toBeNull();
  });
});
