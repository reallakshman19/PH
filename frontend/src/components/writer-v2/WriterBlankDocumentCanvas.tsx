import React from 'react';
import type { WriterDocumentMetaV2 } from '@/core/writer-v2/types';
import {
  createWriterBlankDocumentPageDescriptors,
} from '@/core/writer-v2/writerBlankDocumentLayout';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { prepareBlankWriterFlowPreview, type BlankWriterFlowPreview } from '@/core/writer-v2/export/blankWriterFlowPreview';
import { useToastStore } from '@/core/toast/store';
import { useEditorStore } from '@/core/editor/store';
import { WriterBlankPageCanvas } from './WriterBlankPageCanvas';
import { BlankDocumentPageSetupDialog } from './BlankDocumentPageSetupDialog';
import { BlankDocumentRenameDialog } from './BlankDocumentRenameDialog';

export interface WriterBlankDocumentCanvasProps {
  documentMeta?: WriterDocumentMetaV2 | null;
  scale?: number;
  showMarginGuides?: boolean;
  className?: string;
}

const pageActionBtnCls =
  'border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs px-2 py-0.5 leading-[18px] cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed';

export const WriterBlankDocumentCanvas: React.FC<WriterBlankDocumentCanvasProps> = ({
  documentMeta: documentMetaProp,
  scale = 1,
  showMarginGuides = true,
  className = '',
}) => {
  const [pageSetupOpen, setPageSetupOpen] = React.useState(false);
  const [renameOpen, setRenameOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const activeMode = useEditorStore((state) => state.activeMode);
  const setActiveMode = useEditorStore((state) => state.setActiveMode);
  const activeBlankPage = useWriterV2Store((state) => state.activeBlankPage);
  const setActiveBlankPage = useWriterV2Store((state) => state.setActiveBlankPage);

  const storeDocumentMeta = useWriterV2Store((state) => state.documentMeta);
  const addBlankWriterPage = useWriterV2Store((state) => state.addBlankWriterPage);
  const duplicateBlankWriterPage = useWriterV2Store((state) => state.duplicateBlankWriterPage);
  const removeBlankWriterPage = useWriterV2Store((state) => state.deleteBlankWriterPage);
  const updateBlankWriterPageSetup = useWriterV2Store((state) => state.updateBlankWriterPageSetup);
  const renameBlankWriterDocument = useWriterV2Store((state) => state.renameBlankWriterDocument);
  const documentMeta = documentMetaProp ?? storeDocumentMeta;
  const elements = useWriterV2Store(state => state.elements);
  const activeId = useWriterV2Store(state => state.activeId);
  const editingId = useWriterV2Store(state => state.editingId);
  const selected = elements.find(element => element.id === activeId);
  const flowStory = elements.find(element => element.flowToPages === true && !element.hidden);
  const [flowResult, setFlowResult] = React.useState<{
    meta: WriterDocumentMetaV2; elements: typeof elements; plan?: BlankWriterFlowPreview | null; error?: string;
  } | null>(null);
  React.useEffect(() => {
    if (!documentMeta || documentMeta.mode !== 'blankDocument') return;
    const publish = (count: number) => useWriterV2Store.getState().publishBlankFlowView(documentMeta, elements, count);
    if (!flowStory) {
      // Defer the state change until after the render that removed the story.
      queueMicrotask(() => publish(documentMeta.pageCount));
      return;
    }
    let current = true;
    void prepareBlankWriterFlowPreview(documentMeta, elements).then(
      plan => {
        if (!current) return;
        setFlowResult({ meta: documentMeta, elements, plan });
        publish(plan?.pageCount ?? documentMeta.pageCount);
      },
      error => {
        if (!current) return;
        setFlowResult({ meta: documentMeta, elements, error: error instanceof Error ? error.message : String(error) });
        publish(documentMeta.pageCount);
      },
    );
    return () => { current = false; };
  }, [documentMeta, elements, flowStory]);
  const validFlowResult = flowStory && flowResult?.meta === documentMeta && flowResult.elements === elements ? flowResult : null;
  const flow = validFlowResult?.plan;
  const realPageCount = documentMeta?.mode === 'blankDocument' ? documentMeta.pageCount : 0;
  const pageCount = flow?.pageCount ?? realPageCount;
  const pages = React.useMemo(
    () => createWriterBlankDocumentPageDescriptors(documentMeta ? { ...documentMeta, pageCount } : null),
    [documentMeta, pageCount],
  );
  const setFlow = async (id: string, enabled: boolean) => {
    try {
      const result = await useWriterV2Store.getState().dispatchWriterCommandDurableLatest(state => {
        const target = state.elements.find(element => element.id === id);
        if (state.documentMeta?.mode !== 'blankDocument' || !target || target.locked || target.hidden
          || !['richTextBox', 'richNote', 'tableBox'].includes(target.type)
          || (enabled && (target.pageIndex !== state.documentMeta.pageCount - 1
            || state.elements.some(element => element.id !== id && element.flowToPages === true && !element.hidden)))) return null;
        return { type: 'UPDATE_WRITER_ELEMENT', id, patch: { flowToPages: enabled } };
      });
      if (!result.changed) throw new Error(result.reason);
    } catch (error) {
      useToastStore.getState().addToast({ type: 'error', title: 'Auto-flow was not changed', message: String(error) });
    }
  };

  React.useEffect(() => {
    if (!containerRef.current || documentMeta?.mode !== 'blankDocument') return;
    const targetEl = containerRef.current.querySelector<HTMLElement>(
      `[data-page-index="${activeBlankPage - 1}"]`,
    );
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeBlankPage, documentMeta?.mode]);

  if (!documentMeta || documentMeta.mode !== 'blankDocument') {
    return (
      <div
        className={className}
        data-testid="writer-blank-document-empty"
      >
        No blank Writer document is active.
      </div>
    );
  }

  const showModeGuidance =
    activeMode === 'annotate' || activeMode === 'draw' || activeMode === 'organize';

  return (
    <div
      ref={containerRef}
      className={`flex flex-col items-center gap-6 h-full min-h-full p-6 md:p-8 bg-slate-200 dark:bg-slate-950 overflow-auto ${className}`}
      data-testid="writer-blank-document-canvas"
      data-writer-blank-document="true"
    >
      {showModeGuidance && (
        <div
          data-testid="writer-blank-document-mode-banner"
          className="w-full max-w-2xl flex items-center justify-between gap-3 px-4 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 shadow-xs"
        >
          <span>
            Blank Canvas documents are authored in <strong>Write</strong> mode. Export to PDF from the Writer toolbar to use PDF Draw, Annotate, or Organize tools.
          </span>
          <button
            type="button"
            data-testid="writer-blank-switch-to-write-btn"
            onClick={() => setActiveMode('write')}
            className="shrink-0 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-medium text-xs transition-colors cursor-pointer"
          >
            Switch to Write
          </button>
        </div>
      )}

      <div
        data-testid="writer-blank-document-title-row"
        className="flex items-center gap-2 text-slate-900 dark:text-slate-100 text-sm font-semibold select-none"
      >
        <span data-testid="writer-blank-document-title">
          {documentMeta.title ?? 'Untitled document'}
        </span>
        <button
          type="button"
          data-testid="writer-blank-document-rename-button"
          onClick={() => setRenameOpen(true)}
          className={pageActionBtnCls}
        >
          Rename
        </button>
      </div>

      <div
        data-testid="writer-blank-document-top-controls"
        className="flex items-center gap-2 text-slate-700 dark:text-slate-300 text-xs select-none"
      >
        <span>
          {pageCount} {pageCount === 1 ? 'page' : 'pages'} · {Math.round(documentMeta.pageSetup.width)} × {Math.round(documentMeta.pageSetup.height)} pt
        </span>
        <button
          type="button"
          data-testid="writer-blank-document-page-setup-button"
          onClick={() => setPageSetupOpen(true)}
          className={pageActionBtnCls}
        >
          Page setup
        </button>
        <button
          type="button"
          data-testid="writer-blank-document-add-page-button"
          onClick={() => addBlankWriterPage()}
          disabled={Boolean(flowStory)}
          title={flowStory ? 'Turn off Auto-flow before adding a manual page after the story' : undefined}
          className={pageActionBtnCls}
        >
          Add page
        </button>
      </div>

      {flowStory && (
        <div className="flex items-center gap-2 text-xs">
          {flowStory.type === 'tableBox' && <span>Use Table Properties to edit the source rows.</span>}
          <span>{flow ? 'Auto-flow on' : validFlowResult?.error ? 'Auto-flow needs attention' : 'Laying out Auto-flow pages…'}</span>
          <button type="button" className={pageActionBtnCls} disabled={Boolean(editingId)} onClick={() => void setFlow(flowStory.id, false)}>
            Turn off Auto-flow
          </button>
        </div>
      )}
      {!flowStory && selected && ['richTextBox', 'richNote', 'tableBox'].includes(selected.type) && selected.pageIndex === realPageCount - 1 && (
        <button type="button" className={pageActionBtnCls} disabled={Boolean(editingId || selected.locked)}
          onClick={() => void setFlow(selected.id, true)}>
          {selected.type === 'tableBox' ? 'Auto-flow table' : 'Auto-flow to next page'}
        </button>
      )}
      {validFlowResult?.error && <div role="alert" className="max-w-xl rounded bg-amber-50 p-2 text-xs text-amber-950">{validFlowResult.error}</div>}

      {pages.map((page) => (
        <div
          key={page.pageIndex}
          data-testid="writer-blank-document-page-frame"
          data-page-index={page.pageIndex}
          onClick={() => setActiveBlankPage(page.pageIndex + 1)}
          className="flex flex-col items-center gap-2"
        >
          <div
            data-testid="writer-blank-document-page-toolbar"
            className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 select-none"
          >
            <span data-testid="writer-blank-document-page-label">
              {page.label}{page.pageIndex >= realPageCount ? ' · Auto-flow' : ''}
            </span>
            <button
              type="button"
              data-testid="writer-blank-document-insert-page-after-button"
              onClick={(e) => {
                e.stopPropagation();
                addBlankWriterPage(page.pageIndex);
              }}
              disabled={Boolean(flowStory) && page.pageIndex >= realPageCount - 1}
              className={pageActionBtnCls}
            >
              Insert after
            </button>
            <button
              type="button"
              data-testid="writer-blank-document-duplicate-page-button"
              onClick={(e) => {
                e.stopPropagation();
                duplicateBlankWriterPage(page.pageIndex);
              }}
              disabled={Boolean(flowStory) && page.pageIndex >= realPageCount - 1}
              className={pageActionBtnCls}
            >
              Duplicate
            </button>
            <button
              type="button"
              data-testid="writer-blank-document-remove-page-button"
              onClick={(e) => {
                e.stopPropagation();
                removeBlankWriterPage(page.pageIndex);
              }}
              disabled={realPageCount <= 1 || (Boolean(flowStory) && page.pageIndex >= realPageCount - 1)}
              className={pageActionBtnCls}
            >
              Remove
            </button>
          </div>
          <WriterBlankPageCanvas
            pageIndex={page.pageIndex}
            documentMeta={documentMeta}
            scale={scale}
            showMarginGuides={showMarginGuides}
            flow={flow}
          />
        </div>
      ))}

      <BlankDocumentRenameDialog
        open={renameOpen}
        title={documentMeta.title ?? 'Untitled document'}
        onCancel={() => setRenameOpen(false)}
        onRename={(title) => {
          renameBlankWriterDocument(title);
          setRenameOpen(false);
        }}
      />

      <BlankDocumentPageSetupDialog
        open={pageSetupOpen}
        pageSetup={documentMeta.pageSetup}
        onCancel={() => setPageSetupOpen(false)}
        onApply={(pageSetup) => {
          updateBlankWriterPageSetup(pageSetup);
          setPageSetupOpen(false);
        }}
      />
    </div>
  );
};
