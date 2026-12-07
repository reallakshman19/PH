import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { PDFDocument } from 'pdf-lib';

const mocks = vi.hoisted(() => ({
  inspectPdfSignatureRisk: vi.fn(),
  composeEditablePdf: vi.fn(),
  composeCommittedPdf: vi.fn(),
  savePdfBytes: vi.fn(),
  downloadBytes: vi.fn(),
  saveAnnotations: vi.fn(),
  addToast: vi.fn(),
  commitWorkingCopy: vi.fn(),
  setSessionState: vi.fn(),
  beginSaveOperation: vi.fn(),
  beginExportOperation: vi.fn(),
  completeSaveOperation: vi.fn(),
  failSaveOperation: vi.fn(),
  recordSaveExportAction: vi.fn(),
  setSaveHandle: vi.fn(),
  clearWriterElementsAfterCommit: vi.fn(),
  session: {
    workingBytes: new Uint8Array([1, 2, 3]),
    fileName: 'signed.pdf',
    pageCount: 1,
    saveHandle: null as FileSystemFileHandle | null,
    saveFileFingerprint: null as string | null,
    isDirty: true,
    documentKey: 'sha256:opened',
  },
  annotations: [] as unknown[],
  hydratedDocumentKey: 'sha256:opened' as string | null,
  nativeIntegrity: { status: 'COMPLETE', documentKey: 'sha256:opened' },
  nativeDeletionTombstones: [] as unknown[],
  sessionGeneration: 1,
  writerElements: [] as unknown[],
}));

vi.mock('@/core/pdf-signatures/signatureRisk', () => ({
  inspectPdfSignatureRisk: mocks.inspectPdfSignatureRisk,
}));

vi.mock('@/core/admission/openPdf', () => ({
  admitAndOpenPdfFile: vi.fn(),
  firstAdmissionErrorMessage: vi.fn(() => null),
}));

vi.mock('@/core/logger/service', () => ({
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/core/document/commitPipeline', () => ({
  composeEditablePdf: mocks.composeEditablePdf,
  composeCommittedPdf: mocks.composeCommittedPdf,
}));

vi.mock('@/adapters/file/FileAdapter', () => ({
  FileAdapter: {
    pickPdfFileSources: vi.fn(),
    savePdfBytes: mocks.savePdfBytes,
    hashBytes: async () => 'sha256:output',
    downloadBytes: mocks.downloadBytes,
  },
}));

vi.mock('@/core/annotations/persistence', () => ({
  saveAnnotations: mocks.saveAnnotations,
}));

vi.mock('@/core/session/store', () => {
  const getState = () => ({
    ...mocks.session,
    setSaveHandle: mocks.setSaveHandle,
    recordSaveExportAction: mocks.recordSaveExportAction,
    commitWorkingCopy: mocks.commitWorkingCopy,
    beginSaveOperation: mocks.beginSaveOperation,
    beginExportOperation: mocks.beginExportOperation,
    completeSaveOperation: mocks.completeSaveOperation,
    failSaveOperation: mocks.failSaveOperation,
  });
  return {
    getDocumentSessionGeneration: () => mocks.sessionGeneration,
    useSessionStore: Object.assign((selector: (state: unknown) => unknown) => selector(getState()), {
      getState,
      setState: mocks.setSessionState,
    }),
  };
});

vi.mock('@/core/annotations/store', () => ({
  useAnnotationStore: Object.assign((selector: (state: unknown) => unknown) => selector({
    annotations: mocks.annotations,
    hydratedDocumentKey: mocks.hydratedDocumentKey,
    nativeIntegrity: mocks.nativeIntegrity,
    nativeDeletionTombstones: mocks.nativeDeletionTombstones,
  }), {
    getState: () => ({
      annotations: mocks.annotations,
      hydratedDocumentKey: mocks.hydratedDocumentKey,
      nativeIntegrity: mocks.nativeIntegrity,
      nativeDeletionTombstones: mocks.nativeDeletionTombstones,
    }),
  }),
}));

vi.mock('@/core/callout/store', () => ({
  useCalloutStore: Object.assign((selector: (state: unknown) => unknown) => selector({ elements: mocks.writerElements }), {
    getState: () => ({ elements: mocks.writerElements }),
  }),
}));

vi.mock('@/core/toast/store', () => ({
  useToastStore: (selector: (state: unknown) => unknown) => selector({
    addToast: mocks.addToast,
  }),
}));

import { ToolbarFile } from './ToolbarFile';
import { PdfDiskWriteError } from '@/adapters/file/PdfDiskWriteError';

describe('ToolbarFile signed PDF Save preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.workingBytes = new Uint8Array([1, 2, 3]);
    mocks.session.fileName = 'signed.pdf';
    mocks.session.saveHandle = null;
    mocks.session.saveFileFingerprint = null;
    mocks.sessionGeneration = 1;
    mocks.annotations = [];
    mocks.hydratedDocumentKey = 'sha256:opened';
    mocks.nativeIntegrity = { status: 'COMPLETE', documentKey: 'sha256:opened' };
    mocks.nativeDeletionTombstones = [];
    mocks.writerElements = [];
    mocks.inspectPdfSignatureRisk.mockResolvedValue({
      status: 'SIGNED',
      signatureCount: 1,
      evidence: ['BYTE_RANGE_AND_CONTENTS'],
    });
    mocks.composeEditablePdf.mockResolvedValue({
      bytes: new Uint8Array([9, 9, 9]),
      pageCount: 1,
      documentKey: 'sha256:saved',
      committedAnnotationCount: 0,
      committedWriterElementCount: 0,
      hadAnnotations: false,
      hadWriterElements: false,
      writerExportWarnings: [],
    });
    mocks.saveAnnotations.mockResolvedValue(undefined);
    mocks.savePdfBytes.mockResolvedValue(null);
  });

  it('saves an unsigned PDF without showing the signature warning', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({
      status: 'UNSIGNED',
      signatureCount: 0,
      evidence: [],
    });

    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mocks.composeEditablePdf).toHaveBeenCalledTimes(1);
      expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    });

    expect(screen.queryByText(/may invalidate existing digital signatures/i)).toBeNull();
    expect(mocks.inspectPdfSignatureRisk).toHaveBeenCalledTimes(1);
  });

  it('does not save a different document when inspection finishes after a session switch', async () => {
    let finish!: (value: { status: string; signatureCount: number; evidence: never[] }) => void;
    mocks.inspectPdfSignatureRisk.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(finish).toBeDefined();
    mocks.sessionGeneration += 1;
    await act(async () => finish({ status: 'UNSIGNED', signatureCount: 0, evidence: [] }));
    expect(mocks.beginSaveOperation).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('does not apply signature warning confirmation to a different document', async () => {
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const confirm = await screen.findByRole('button', { name: 'Save Anyway' });
    mocks.sessionGeneration += 1;
    fireEvent.click(confirm);
    expect(mocks.beginSaveOperation).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('keeps editable Save available when annotation hydration is incomplete', async () => {
    mocks.hydratedDocumentKey = null;
    mocks.nativeIntegrity = { status: 'INCOMPLETE', documentKey: 'sha256:opened' };
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.composeEditablePdf.mockResolvedValueOnce({
      bytes: new Uint8Array([1,2,3]), pageCount: 1, recoveryWarnings: ['Original annotations retained'],
    });
    render(<ToolbarFile />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledWith(expect.any(Uint8Array), 'signed-editable-with-warnings.pdf'));
    expect(mocks.composeEditablePdf).toHaveBeenCalledWith(expect.objectContaining({
      recoverIndependentStages: true, nativeAuthorizationWarning: expect.any(String),
    }));
    expect(mocks.saveAnnotations).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('fails safe when signature state is unknown and waits for explicit confirmation', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({
      status: 'UNKNOWN',
      signatureCount: 0,
      evidence: [],
      reason: 'PDF_PARSE_FAILED',
    });

    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(/could not determine whether this PDF contains digital signatures/i),
    ).toBeInTheDocument();
    expect(mocks.beginSaveOperation).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.saveAnnotations).not.toHaveBeenCalled();
    expect(mocks.commitWorkingCopy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save Anyway' }));

    await waitFor(() => {
      expect(mocks.composeEditablePdf).toHaveBeenCalledTimes(1);
      expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    });
  });

  it('warns before any save side effect and Cancel leaves the document untouched', async () => {
    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/may invalidate existing digital signatures/i)).toBeInTheDocument();
    expect(mocks.inspectPdfSignatureRisk).toHaveBeenCalledWith(mocks.session.workingBytes);
    expect(mocks.beginSaveOperation).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.saveAnnotations).not.toHaveBeenCalled();
    expect(mocks.commitWorkingCopy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mocks.beginSaveOperation).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.saveAnnotations).not.toHaveBeenCalled();
    expect(mocks.commitWorkingCopy).not.toHaveBeenCalled();
  });

  it('continues through the existing editable Save path only after confirmation', async () => {
    // Emulate an acknowledged file-system write rather than an unverified download.
    mocks.savePdfBytes.mockResolvedValue({} as FileSystemFileHandle);
    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Save Anyway' });
    fireEvent.click(screen.getByRole('button', { name: 'Save Anyway' }));

    await waitFor(() => {
      expect(mocks.composeEditablePdf).toHaveBeenCalledTimes(1);
      expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    });

    expect(mocks.inspectPdfSignatureRisk).toHaveBeenCalledTimes(1);
    expect(mocks.beginSaveOperation).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.setSessionState).toHaveBeenCalledWith({
      isDirty: false, isDocumentDirty: false, isReviewDirty: false, isSessionDirty: false,
    }));
    expect(mocks.commitWorkingCopy).not.toHaveBeenCalled();
    expect(mocks.clearWriterElementsAfterCommit).not.toHaveBeenCalled();
  });

  it('stops before writing when an edit arrives during PDF composition, then saves it on retry', async () => {
    const handle = {} as FileSystemFileHandle;
    mocks.savePdfBytes.mockResolvedValue(handle);
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0, evidence: [] });
    const composed = { bytes: new Uint8Array([9, 9, 9]), pageCount: 1, documentKey: 'sha256:saved' };
    let finishComposition!: (result: typeof composed) => void;
    const composing = new Promise<typeof composed>((resolve) => { finishComposition = resolve; });
    mocks.composeEditablePdf.mockReturnValueOnce(composing);
    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.composeEditablePdf).toHaveBeenCalledTimes(1));
    mocks.annotations = [{ id: 'edit-before-write', data: {} }];
    await act(async () => { finishComposition(composed); });

    const retry = 'Cannot safely save: the document changed during Save. Retry to include the latest edits.';
    expect(mocks.failSaveOperation).toHaveBeenCalledWith(retry);
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Save Failed', message: retry }));
    expect(mocks.saveAnnotations).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    expect(mocks.setSessionState).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.completeSaveOperation).toHaveBeenCalledWith('Saved signed.pdf'));
    expect(mocks.composeEditablePdf).toHaveBeenLastCalledWith(expect.objectContaining({ annotations: mocks.annotations }));
    expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    expect(mocks.setSaveHandle).toHaveBeenCalledExactlyOnceWith(handle, 'sha256:output');
  });

  it('finishes a write already started without marking a newer edit as saved', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0, evidence: [] });
    const savedAnnotations = [{ id: 'snapshot-annotation', data: {} }];
    mocks.annotations = savedAnnotations;
    const handle = {} as FileSystemFileHandle;
    let finishWrite!: (result: FileSystemFileHandle) => void;
    const writing = new Promise<FileSystemFileHandle>((resolve) => { finishWrite = resolve; });
    mocks.savePdfBytes.mockReturnValueOnce(writing);
    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1));
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    mocks.annotations = [...savedAnnotations, { id: 'edit-during-write', data: {} }];
    await act(async () => { finishWrite(handle); });

    expect(mocks.completeSaveOperation).toHaveBeenCalledWith('Saved signed.pdf; newer changes remain unsaved');
    expect(mocks.failSaveOperation).not.toHaveBeenCalled();
    expect(mocks.saveAnnotations).toHaveBeenCalledTimes(1);
    expect(mocks.saveAnnotations).toHaveBeenCalledWith('sha256:opened', savedAnnotations, {
      nativeDeletionTombstones: mocks.nativeDeletionTombstones,
    });
    expect(mocks.setSessionState).not.toHaveBeenCalled();
  });

  it('does not report an unverified anchor download as a durable Save', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({
      status: 'UNSIGNED', signatureCount: 0, evidence: [],
    });
    // No File System Access API receipt: FileAdapter returns null after starting a download.
    mocks.savePdfBytes.mockResolvedValue(null);
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'info',
      title: 'Download Started — Save Not Confirmed',
    })));
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    expect(mocks.setSessionState).not.toHaveBeenCalledWith({
      isDirty: false, isDocumentDirty: false, isReviewDirty: false, isSessionDirty: false,
    });
    expect(mocks.setSessionState).toHaveBeenCalledWith(expect.objectContaining({
      saveState: expect.objectContaining({ status: 'idle' }),
    }));
    expect(mocks.recordSaveExportAction).toHaveBeenCalledWith(
      { type: 'DOWNLOAD_PROCESSED_PDF' }, 'success',
      expect.stringContaining('cannot be verified'),
    );
  });

  it('automatically downloads an editable recovery copy after picker denial', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.savePdfBytes.mockRejectedValueOnce(new DOMException('picker restricted', 'NotAllowedError'));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed-editable-recovery.pdf'));
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({title: 'Save recovered as download'}));
    expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
  });

  it('requests write access during the Save click, then saves through the guarded opened handle', async () => {
    let grant!: (value: PermissionState) => void;
    const requestPermission = vi.fn(() => new Promise<PermissionState>(resolve => { grant = resolve; }));
    const handle = { requestPermission } as unknown as FileSystemFileHandle;
    mocks.session.saveHandle = handle;
    mocks.session.saveFileFingerprint = 'sha256:opened';
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.savePdfBytes.mockResolvedValue(handle);
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(requestPermission).toHaveBeenCalledExactlyOnceWith({ mode: 'readwrite' });
    expect(mocks.inspectPdfSignatureRisk).not.toHaveBeenCalled();
    expect(mocks.composeEditablePdf).not.toHaveBeenCalled();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    await act(async () => grant('granted'));
    await waitFor(() => expect(mocks.completeSaveOperation).toHaveBeenCalledWith('Saved signed.pdf'));
    expect(mocks.savePdfBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed.pdf', handle, {
      expectedFingerprint: 'sha256:opened', assertSnapshotCurrent: expect.any(Function),
    });
  });

  it.each(['denied', 'prompt', 'AbortError', 'SecurityError'] as const)('recovers to a download when write access returns %s', async (outcome) => {
    const requestPermission = vi.fn();
    if (outcome === 'denied' || outcome === 'prompt') requestPermission.mockResolvedValue(outcome);
    else requestPermission.mockRejectedValue(new DOMException('No write access', outcome));
    mocks.session.saveHandle = { requestPermission } as unknown as FileSystemFileHandle;
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed-editable.pdf'));
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Using separate copy', message: expect.stringContaining('Your edits are still open.'),
    }));
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('does not transfer a permission grant to a different file handle', async () => {
    let grant!: (value: PermissionState) => void;
    const requestPermission = vi.fn(() => new Promise<PermissionState>(resolve => { grant = resolve; }));
    mocks.session.saveHandle = { requestPermission } as unknown as FileSystemFileHandle;
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    mocks.session.saveHandle = {} as FileSystemFileHandle;
    await act(async () => grant('granted'));

    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Saved with warning', message: expect.stringContaining('destination changed'),
    })));
    expect(mocks.downloadBytes).toHaveBeenCalledOnce();
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('treats picker cancellation as a no-op on the file, not a download or a failed save', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.savePdfBytes.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Save Cancelled' })));
    expect(mocks.failSaveOperation).not.toHaveBeenCalled();
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
  });

  it('recovers a failed disk close without treating it as picker cancellation or durable Save', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.savePdfBytes.mockRejectedValueOnce(new PdfDiskWriteError('close', new DOMException('failed to finish', 'AbortError')));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed-editable-recovery.pdf'));
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Save recovered as download', message: expect.stringContaining('browser could not finish saving'),
    }));
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
  });

  it('continues delivery when the local recovery journal fails', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.saveAnnotations.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed-editable-with-warnings.pdf'));
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Saved with warning', message: expect.stringContaining('Local annotation recovery storage unavailable'),
    }));
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
  });

  it('recovers the last reopenable PDF instead of reporting a durable save when composition fails', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 600]);
    const source = new Uint8Array(await pdf.save());
    mocks.session.workingBytes = source;
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.composeEditablePdf.mockRejectedValueOnce(new Error('Composition unavailable'));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(source, 'signed-editable-recovery.pdf'));
    const recovered = await PDFDocument.load(mocks.downloadBytes.mock.calls[0][0]);
    expect(recovered.getPage(0).getSize()).toEqual({ width: 400, height: 600 });
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Save recovered as download', message: expect.stringContaining('pending overlay edits may not be included'),
    }));
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    expect(mocks.setSessionState).toHaveBeenCalledWith(expect.objectContaining({ isDirty: true }));
  });

  it('reports an unrecoverable composition failure when no bytes can be prepared', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.composeEditablePdf.mockRejectedValueOnce(new Error('No valid PDF bytes'));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.failSaveOperation).toHaveBeenCalled());
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
  });

  it.each([
    ['Save', 'Save Failed'],
    ['Download editable copy', 'Editable Download Failed'],
  ])('explains a native rich-text composition error for %s without writing a PDF', async (button, title) => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    mocks.composeEditablePdf.mockRejectedValueOnce(new Error('NATIVE_RICH_TEXT_EDIT_UNSUPPORTED: imported-note: text.'));
    render(<ToolbarFile />);
    if (button === 'Download editable copy') fireEvent.click(screen.getByRole('button', { name: 'Recovery' }));
    fireEvent.click(screen.getByRole('button', { name: button }));

    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledExactlyOnceWith({
      type: 'error', title,
      message: 'An imported rich-text annotation could not be preserved. No PDF was written. Your edits are still open.',
    }));
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
  });

  it.each(['Save', 'Download editable copy'])('downloads a warned copy for %s and keeps the original dirty', async (button) => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0 });
    const handle = { requestPermission: vi.fn().mockResolvedValue('granted') } as unknown as FileSystemFileHandle;
    mocks.session.saveHandle = handle;
    mocks.session.saveFileFingerprint = 'sha256:opened';
    const bytes = new Uint8Array([9, 9, 9]);
    mocks.composeEditablePdf.mockResolvedValueOnce({
      bytes, pageCount: 1,
      deferredNativeEdits: [
        { pageNumber: 1, type: 'stamp', annotationId: 'vendor-stamp', reason: 'Imported artwork could not be changed.' },
      ],
    });
    render(<ToolbarFile />);
    if (button === 'Download editable copy') fireEvent.click(screen.getByRole('button', { name: 'Recovery' }));
    fireEvent.click(screen.getByRole('button', { name: button }));

    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledWith(bytes, 'signed-editable-with-warnings.pdf'));
    expect(mocks.composeEditablePdf).toHaveBeenCalledWith(expect.objectContaining({ preserveUnsupportedNativeEdits: true }));
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Saved with warning', message: expect.stringContaining('Page 1, stamp (vendor-stamp)'),
    }));
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
    expect(mocks.setSaveHandle).not.toHaveBeenCalled();
    expect(mocks.setSessionState).not.toHaveBeenCalledWith(expect.objectContaining({ isDirty: false }));
    expect(mocks.setSessionState).toHaveBeenCalledWith(expect.objectContaining({ isDirty: true }));
  });

  it('requires confirmation before downloading a rewritten copy of a signed PDF', async () => {
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'SIGNED', signatureCount: 1 });
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Recovery' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download editable copy' }));
    const confirm = await screen.findByRole('button', { name: 'Save Anyway' });
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledOnce());
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('shows the underlying flattened PDF export failure', async () => {
    mocks.composeCommittedPdf.mockRejectedValueOnce(
      new Error('Unable to encode a PDF annotation'),
    );

    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Export flattened PDF' }));

    await waitFor(() => {
      expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
        type: 'error',
        title: 'Export Failed',
        message: 'Failed to export the document: Unable to encode a PDF annotation',
      }));
    });
    expect(mocks.savePdfBytes).not.toHaveBeenCalled();
  });

  it('does not open Save As after a failed handle write for a previous session', async () => {
    mocks.session.saveHandle = {} as FileSystemFileHandle;
    mocks.inspectPdfSignatureRisk.mockResolvedValue({ status: 'UNSIGNED', signatureCount: 0, evidence: [] });
    let rejectWrite!: (error: Error) => void;
    mocks.savePdfBytes.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
    render(<ToolbarFile />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rejectWrite).toBeDefined());
    mocks.sessionGeneration += 1;
    await act(async () => rejectWrite(new DOMException('stale handle', 'NotReadableError')));
    expect(mocks.savePdfBytes).toHaveBeenCalledTimes(1);
    expect(mocks.failSaveOperation).not.toHaveBeenCalled();
  });

  it('does not fall back to an unguarded Save As when a bound target cannot be written', async () => {
    const staleHandle = {} as FileSystemFileHandle;
    mocks.session.saveHandle = staleHandle;
    mocks.session.saveFileFingerprint = 'sha256:opened';
    mocks.savePdfBytes.mockRejectedValueOnce(new DOMException('stale handle', 'NotReadableError'));

    render(<ToolbarFile />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save Anyway' }));

    await waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), 'signed-editable-recovery.pdf'));
    expect(mocks.inspectPdfSignatureRisk).toHaveBeenCalledTimes(1);
    expect(mocks.savePdfBytes).toHaveBeenCalledExactlyOnceWith(
      expect.any(Uint8Array), 'signed.pdf', staleHandle,
      { expectedFingerprint: 'sha256:opened', assertSnapshotCurrent: expect.any(Function) },
    );
    expect(mocks.downloadBytes).toHaveBeenCalledTimes(1);
    expect(mocks.completeSaveOperation).not.toHaveBeenCalled();
    expect(mocks.setSaveHandle).not.toHaveBeenCalled();
  });
});
