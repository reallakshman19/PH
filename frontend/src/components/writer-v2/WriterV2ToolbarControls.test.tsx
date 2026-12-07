import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { BLANK_DOCUMENT_EVENT } from '@/core/document/blankDocumentTypes';
import { WriterV2ToolbarControls } from './WriterV2ToolbarControls';
import { runWriterRichToolbarAction } from '@/core/writer-v2/writerRichToolbarActions';
import { exportCurrentWriterDocx } from '@/core/writer-v2/export/exportCurrentWriterDocx';
import { exportLiveBlankWriterDocx } from '@/core/writer-v2/export/exportLiveBlankWriterDocx';
import { registerWriterEditorFlush } from '@/core/writer-v2/editor/flushWriterEditor';
import { enqueueDocumentOperation } from '@/core/commands/documentOperationQueue';
import { runCurrentWriterExportPreflight, type WriterExportPreflightResult } from '@/core/writer-v2/export/writerExportPreflight';
import { buildCurrentFlattenedPdf } from '@/core/document/fileSaveWorkflow';
import { useToastStore } from '@/core/toast/store';

vi.mock('@/core/document/fileSaveWorkflow', () => ({
  buildCurrentFlattenedPdf: vi.fn(async () => ({ bytes: new Uint8Array([1,2,3]) })),
  performEditablePdfSave: vi.fn(),
}));


vi.mock('@/core/writer-v2/export/exportCurrentWriterPdf', () => ({
  exportCurrentWriterPdf: vi.fn(),
}));

vi.mock('@/core/writer-v2/export/exportCurrentWriterProject', () => ({
  exportCurrentWriterProject: vi.fn(),
}));

vi.mock('@/core/writer-v2/export/exportCurrentWriterRoundTripPdf', () => ({
  exportCurrentWriterRoundTripPdf: vi.fn(),
}));

vi.mock('@/core/writer-v2/export/exportCurrentWriterDocx', () => ({
  exportCurrentWriterDocx: vi.fn(() => Promise.resolve({
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    diagnostics: [],
    blockResult: {
      blocks: [],
      diagnostics: [],
      exportedElementCount: 0,
      skippedHiddenElementCount: 0,
      fatal: false,
    },
    exportedElementCount: 0,
    skippedHiddenElementCount: 0,
    fatal: false,
  })),
}));

vi.mock('@/core/writer-v2/export/exportLiveBlankWriterDocx', () => ({
  exportLiveBlankWriterDocx: vi.fn(() => Promise.resolve({
    bytes: new Uint8Array([4, 5, 6]),
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    diagnostics: [],
    blockResult: {
      blocks: [],
      diagnostics: [],
      exportedElementCount: 0,
      skippedHiddenElementCount: 0,
      fatal: false,
    },
    exportedElementCount: 0,
    skippedHiddenElementCount: 0,
    fatal: false,
  })),
}));

vi.mock('@/core/writer-v2/export/projectImportController', () => ({
  commitStagedWriterProjectImport: vi.fn(),
  importProjectIntoWriterStore: vi.fn(),
  importRoundTripPdfIntoWriterStore: vi.fn(),
  revokeStagedWriterProjectImport: vi.fn(),
  stageStandaloneWriterProject: vi.fn(),
}));

vi.mock('@/core/writer-v2/export/downloadWriterFile', () => ({
  downloadWriterBytes: vi.fn(),
  safeDownloadBaseName: vi.fn((name?: string | null) => name || 'writer-document'),
}));

vi.mock('@/core/writer-v2/writerRichToolbarActions', () => ({
  runWriterRichToolbarAction: vi.fn(() => Promise.resolve({ changed: true, id: 'box-1', message: 'Action complete' })),
}));

vi.mock('@/core/writer-v2/export/writerExportPreflight', () => ({
  runCurrentWriterExportPreflight: vi.fn(() => Promise.resolve({
    hasErrors: false,
    hasWarnings: false,
    diagnostics: [],
    fixableIssues: [],
  })),
}));

vi.mock('@/core/writer-v2/export/writerPreflightFixes', () => ({
  fixRichContentClipIssues: vi.fn(() => Promise.resolve({
    changed: false,
    message: 'No rich content clipping fixes required.',
  })),
}));


const reviewWarning: WriterExportPreflightResult = {
  ok: true, hasErrors: false, hasWarnings: true, pageCount: 1,
  totalElementCount: 0, visibleElementCount: 0, hiddenElementCount: 0,
  textElementCount: 0, tableElementCount: 0, imageElementCount: 0, assetCount: 0,
  issues: [{ code: 'NO_WRITER_OBJECTS', severity: 'warning', message: 'No Writer objects detected.' }],
  byPage: [],
};

describe('WriterV2ToolbarControls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWriterV2Store.getState().clearWriterV2();
    useEditorStore.setState({ activeMode: 'annotate' });
    useSessionStore.getState().openDocument({
      documentKey: 'doc-1',
      fileName: 'sample.pdf',
      bytes: new Uint8Array([37, 80, 68, 70]),
      pageCount: 1,
    });
  });

  it('triggers mainRichBox action on Writer Box click for PDF overlay documents', async () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /Writer Box/i });
    fireEvent.click(button);

    expect(runWriterRichToolbarAction).toHaveBeenCalledWith('mainRichBox');
  });

  it('triggers calloutSnippet action on Callout click for PDF overlay documents', async () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /^Callout$/i });
    fireEvent.click(button);

    expect(runWriterRichToolbarAction).toHaveBeenCalledWith('calloutSnippet');
  });

  it('triggers stampSnippet action on Stamp click for PDF overlay documents', async () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /^Stamp$/i });
    fireEvent.click(button);

    expect(runWriterRichToolbarAction).toHaveBeenCalledWith('stampSnippet');
  });

  it('triggers reviewSnippet action on Review click for PDF overlay documents', async () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /^Review$/i });
    fireEvent.click(button);

    expect(runWriterRichToolbarAction).toHaveBeenCalledWith('reviewSnippet');
  });

  it('triggers noteSnippet action on Note click for PDF overlay documents', async () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /^Note$/i });
    fireEvent.click(button);

    expect(runWriterRichToolbarAction).toHaveBeenCalledWith('noteSnippet');
  });

  it('opens the shared blank document chooser in Writer mode', () => {
    const listener = vi.fn();
    document.addEventListener(BLANK_DOCUMENT_EVENT, listener);
    try {
      render(<WriterV2ToolbarControls />);
      const trigger = screen.getByRole('button', { name: 'Blank Doc' });
      fireEvent.click(trigger);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].detail).toEqual({ mode: 'writer', trigger });
    } finally {
      document.removeEventListener(BLANK_DOCUMENT_EVENT, listener);
    }
  });

  it('uses Writer Box as placement tool in blank document mode', () => {
    useSessionStore.getState().clearDocument();
    useWriterV2Store.getState().createBlankWriterDocument({
      documentFingerprint: 'blank-doc-toolbar',
    });

    render(<WriterV2ToolbarControls />);

    fireEvent.click(screen.getByRole('button', { name: /writer box/i }));

    expect(runWriterRichToolbarAction).not.toHaveBeenCalled();
    expect(useWriterV2Store.getState().activeWriterTool).toBe('richTextBox');
    expect(useEditorStore.getState().activeMode).toBe('write');
  });

  it('uses Callout as placement tool in blank document mode', () => {
    useSessionStore.getState().clearDocument();
    useWriterV2Store.getState().createBlankWriterDocument({
      documentFingerprint: 'blank-doc-toolbar',
    });

    render(<WriterV2ToolbarControls />);

    fireEvent.click(screen.getByRole('button', { name: /^Callout$/i }));

    expect(runWriterRichToolbarAction).not.toHaveBeenCalled();
    expect(useWriterV2Store.getState().activeWriterTool).toBe('textCallout');
    expect(useEditorStore.getState().activeMode).toBe('write');
  });

  it('uses Table as placement tool in blank document mode', () => {
    useSessionStore.getState().clearDocument();
    useWriterV2Store.getState().createBlankWriterDocument({
      documentFingerprint: 'blank-doc-toolbar',
    });

    render(<WriterV2ToolbarControls />);

    fireEvent.click(screen.getByRole('button', { name: /^Table$/i }));

    expect(runWriterRichToolbarAction).not.toHaveBeenCalled();
    expect(useWriterV2Store.getState().activeWriterTool).toBe('tableBox');
    expect(useEditorStore.getState().activeMode).toBe('write');
  });

  it('keeps Table disabled without a blank document or an admitted editable PDF', () => {
    render(<WriterV2ToolbarControls />);

    expect(screen.getByRole('button', { name: /^Table$/i })).toBeDisabled();
  });

  it('sets Select Box Copy tool', () => {
    render(<WriterV2ToolbarControls />);

    fireEvent.click(screen.getByRole('button', { name: /copy region/i }));

    expect(useWriterV2Store.getState().activeWriterTool).toBe('selectBoxCopy');
  });

  it('toggles Select Box Copy tool back to select', () => {
    render(<WriterV2ToolbarControls />);

    const button = screen.getByRole('button', { name: /copy region/i });

    fireEvent.click(button);
    expect(useWriterV2Store.getState().activeWriterTool).toBe('selectBoxCopy');

    fireEvent.click(button);
    expect(useWriterV2Store.getState().activeWriterTool).toBe('select');
  });

  it('disables export buttons when no PDF or blank document is open', () => {
    useSessionStore.getState().clearDocument();
    render(<WriterV2ToolbarControls />);

    expect(screen.getByRole('button', { name: /^docx$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /flatten/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /save project/i })).toBeDisabled();
  });

  it('enables DOCX, PDF, and project export for blank documents', () => {
    useSessionStore.getState().clearDocument();
    useWriterV2Store.getState().createBlankWriterDocument({
      documentFingerprint: 'blank-doc-toolbar',
    });

    render(<WriterV2ToolbarControls />);

    expect(screen.getByRole('button', { name: /^docx$/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /save project/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /flatten/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /^Table$/i })).not.toBeDisabled();
  });

  it('routes blank DOCX toolbar export through live blank exporter', async () => {
    useSessionStore.getState().clearDocument();
    useWriterV2Store.getState().createBlankWriterDocument({
      title: 'Blank Toolbar DOCX',
      documentFingerprint: 'blank-doc-toolbar-docx',
    });

    render(<WriterV2ToolbarControls />);

    fireEvent.click(screen.getByRole('button', { name: /^docx$/i }));

    await waitFor(() => {
      expect(exportLiveBlankWriterDocx).toHaveBeenCalledWith({
        title: 'Blank Toolbar DOCX Writer V2',
      });
    });

    expect(exportCurrentWriterDocx).not.toHaveBeenCalled();
  });

  it('waits for queued creation and live Writer flush before reviewing flattened output', async () => {
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const creation = enqueueDocumentOperation(async () => {
      await paused;
      useWriterV2Store.setState({ editingId: 'recent-box' });
    });
    const liveFlush = vi.fn(async () => {
      await enqueueDocumentOperation(() => useWriterV2Store.setState({ editingId: null }));
      return true;
    });
    const release = registerWriterEditorFlush('recent-box', liveFlush);
    try {
      render(<WriterV2ToolbarControls />);
      fireEvent.click(screen.getByRole('button', { name: 'Flatten', exact: true }));
      expect(runCurrentWriterExportPreflight).not.toHaveBeenCalled();
      await act(async () => { resume(); await creation; });
      await waitFor(() => expect(buildCurrentFlattenedPdf).toHaveBeenCalledTimes(1));
      expect(liveFlush).toHaveBeenCalledOnce();
      expect(liveFlush.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(runCurrentWriterExportPreflight).mock.invocationCallOrder[0]);
    } finally { release(); }
  });

  it('does not continue a warning for a replacement document using the same file name', async () => {
    vi.mocked(runCurrentWriterExportPreflight).mockResolvedValueOnce(reviewWarning);
    render(<WriterV2ToolbarControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Flatten', exact: true }));
    await screen.findByRole('dialog', { name: 'Writer export preflight' });
    act(() => useSessionStore.getState().openDocument({
      documentKey: 'replacement', fileName: 'sample.pdf', bytes: new Uint8Array([37,80,68,70,1]), pageCount: 1,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue', exact: true }));
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toMatch(/Start the export again/));
    expect(buildCurrentFlattenedPdf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Flatten', exact: true }));
    await waitFor(() => expect(buildCurrentFlattenedPdf).toHaveBeenCalledOnce());
  });

  it('reports an unfinished live edit without running preflight and lets the user retry', async () => {
    const release = registerWriterEditorFlush('retry-box', vi.fn(async () => false));
    try {
      act(() => useWriterV2Store.setState({ editingId: 'retry-box' }));
      render(<WriterV2ToolbarControls />);
      const flatten = screen.getByRole('button', { name: 'Flatten', exact: true });
      fireEvent.click(flatten);
      await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toMatch(/finish the open Writer edit.*retry/));
      expect(runCurrentWriterExportPreflight).not.toHaveBeenCalled();
      expect(buildCurrentFlattenedPdf).not.toHaveBeenCalled();
      act(() => useWriterV2Store.setState({ editingId: null }));
      fireEvent.click(flatten);
      await waitFor(() => expect(buildCurrentFlattenedPdf).toHaveBeenCalledOnce());
    } finally { release(); }
  });

  it('renders import project file input', () => {
    render(<WriterV2ToolbarControls />);

    expect(screen.getByLabelText(/import editable writer project or pdf/i)).toBeTruthy();
  });
});
