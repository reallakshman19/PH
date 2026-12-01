import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { nativeSourceForWrite } from '@/core/pdf-annotations/nativeSourceScan';
import { getVerifiedNativeAuthorization } from './nativeSaveAuthorization';

const mocks = vi.hoisted(() => ({
  session: vi.fn(), state: vi.fn(), evidence: vi.fn(),
}));
vi.mock('@/core/session/store', () => ({ useSessionStore: { getState: mocks.session } }));
vi.mock('@/core/annotations/store', () => ({ useAnnotationStore: { getState: mocks.state } }));
vi.mock('@/core/annotations/nativeWriteEvidence', () => ({ verifiedNativeWriteEvidence: mocks.evidence }));

let bytes: Uint8Array;
let state: { annotations: unknown[]; nativeDeletionTombstones: unknown[]; hydratedDocumentKey: string;
  nativeIntegrity: { status: string; documentKey: string } };
let session: { workingBytes: Uint8Array; documentKey: string; historyJournalStoreId: string; pageGraph: { pages: Array<{ pageId: string }> } };
beforeEach(async () => {
  vi.clearAllMocks();
  bytes = new Uint8Array([1, 2, 3]);
  const documentKey = await FileAdapter.hashBytes(bytes);
  state = { annotations: [], nativeDeletionTombstones: [], hydratedDocumentKey: documentKey, nativeIntegrity: { status: 'COMPLETE', documentKey } };
  session = { workingBytes: bytes, documentKey, historyJournalStoreId: 'journal-1', pageGraph: { pages: [{ pageId: 'p1' }] } };
  mocks.session.mockImplementation(() => session);
  mocks.state.mockImplementation(() => state);
});

const scan = { annotations: [], importedCount: 0, skippedCount: 0, sourceRoots: [] };

describe('authorizing reuse does not replace journal verification or currentness', () => {
  it('binds only the result actually read by verified journal evidence for the exact source', async () => {
    mocks.evidence.mockImplementation(async (input) => {
      expect(input.baseBytes).not.toBe(bytes);
      expect(input.baseBytes).toEqual(bytes);
      expect(input.journalStoreId).toEqual('journal-1');
      input.onNativeSourceRead(scan);
      return { verifiedCommandIds: ['issued'], verifiedEditFields: [] };
    });
    const auth = await getVerifiedNativeAuthorization();
    expect(auth.verifiedCommandIds).toEqual(['issued']);
    expect((await nativeSourceForWrite(bytes, auth)).scan).toEqual(scan);
    expect(mocks.evidence).toHaveBeenCalledOnce();
  });

  it.each(['annotations','tombstones','revision','bytes'] as const)('refuses authorization when %s changes during evidence verification', async (key) => {
    mocks.evidence.mockImplementation(async (input) => {
      input.onNativeSourceRead(scan);
      if (key === 'annotations') state = { ...state, annotations: [] };
      if (key === 'tombstones') state = { ...state, nativeDeletionTombstones: [] };
      if (key === 'revision') session = { ...session, documentKey: 'different' };
      if (key === 'bytes') session = { ...session, workingBytes: new Uint8Array(bytes) };
      return {};
    });
    await expect(getVerifiedNativeAuthorization()).rejects.toThrow('changed during Save authorization');
  });

  it('propagates a rejected journal proof even when a source scan occurred', async () => {
    mocks.evidence.mockImplementation(async (input) => {
      input.onNativeSourceRead(scan);
      throw new Error('missing issued history');
    });
    await expect(getVerifiedNativeAuthorization()).rejects.toThrow('missing issued history');
  });
});
