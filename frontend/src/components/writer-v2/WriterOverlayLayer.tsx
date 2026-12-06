import React, { useState } from 'react';
import type { WriterPageViewport } from '@/core/writer-v2/types';
import {
  getViewportSize,
  viewportToPdfPoint,
} from '@/core/writer-v2/coordinateTransform';
import { getVisibleWriterElements } from '@/core/writer-v2/writerCommandStore';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import {
  dispatchDurableWriterUiCommand,
} from '@/core/writer-v2/durableWriterUiDispatch';
import { createWriterElementFromPlacement } from '@/core/writer-v2/writerPlacement';
import { shouldWriterOverlayCapturePlacement } from '@/core/writer-v2/writerToolPolicy';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { WriterPdfFlowControls, usePdfWriterFlowPreview } from './WriterPdfFlowControls';
import { WriterElementBox } from './WriterElementBox';
import { useWriterTableCellDraft, withWriterFlowCellDraft } from './writerTableCellDraft';
import { SelectBoxCopyLayer } from '@/components/select-box-copy/SelectBoxCopyLayer';

export interface WriterOverlayLayerProps {
  pageNumber: number;
  viewport: WriterPageViewport;
}

export const WriterOverlayLayer: React.FC<WriterOverlayLayerProps> = ({
  pageNumber,
  viewport,
}) => {
  const pageIndex = pageNumber - 1;
  const size = getViewportSize(viewport);

  const activeMode = useEditorStore((state) => state.activeMode);
  const allElements = useWriterV2Store((state) => state.elements);
  const selectedIds = useWriterV2Store((state) => state.selectedIds);
  const activeWriterTool = useWriterV2Store((state) => state.activeWriterTool);
  const currentDocumentFingerprint = useWriterV2Store(
    (state) => state.currentDocumentFingerprint,
  );
  const dispatchWriterCommand = useWriterV2Store(
    (state) => state.dispatchWriterCommand,
  );
  const setActiveWriterTool = useWriterV2Store(
    (state) => state.setActiveWriterTool,
  );

  const [chipDismissed, setChipDismissed] = useState(
    () => sessionStorage.getItem('writerHonestyChipDismissed') === '1',
  );

  const sessionDocumentKey = useSessionStore((state) => state.documentKey);
  const allowPdfTablePlacement = useSessionStore(state => Boolean(state.workingBytes && state.pageGraph && !state.isEncryptedSource));
  const canPlace = shouldWriterOverlayCapturePlacement(activeWriterTool, { allowPdfTablePlacement });
  const fileName = useSessionStore((state) => state.fileName);

  const editingId = useWriterV2Store(state => state.editingId);
  const story = allElements.find(element => element.pdfFlowSlots !== undefined && !element.hidden);
  const candidate = allElements.find(element => element.pageIndex === pageIndex && selectedIds.includes(element.id)
    && ['richNote', 'richTextBox', 'tableBox'].includes(element.type) && !element.hidden && !element.locked);
  const draft = useWriterTableCellDraft(state => state.draft?.elementId === story?.id ? state.draft : null);
  const projectedElements = withWriterFlowCellDraft(allElements, story, draft);
  const pdfFlow = usePdfWriterFlowPreview(story, projectedElements, projectedElements !== allElements ? draft?.owner : undefined);
  const replaceSource = Boolean(pdfFlow?.flow && story && editingId !== story.id);
  const elements = React.useMemo(
    () => getVisibleWriterElements({ elements: allElements, selectedIds: [], activeId: null, undoStack: [], redoStack: [], dirty: false }, pageIndex),
    [allElements, pageIndex],
  );

  const placeWriterElement = async (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const pdfPoint = viewportToPdfPoint(
      {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      },
      viewport,
    );

    const documentFingerprint =
      currentDocumentFingerprint ??
      sessionDocumentKey ??
      fileName ??
      'writer-v2-unsaved-document';

    const maxZIndex = allElements.reduce(
      (max, element) => Math.max(max, element.style.zIndex),
      0,
    );

    const element = createWriterElementFromPlacement({
      tool: activeWriterTool,
      documentFingerprint,
      pageIndex,
      clickPoint: pdfPoint,
      pageBounds: {
        x: 0,
        y: 0,
        width: viewport.pdfWidth,
        height: viewport.pdfHeight,
      },
      zIndex: maxZIndex + 1,
      allowPdfTablePlacement,
    });

    if (!element) return;

    try {
      const result =
        await dispatchDurableWriterUiCommand(
          {
            type: 'ADD_WRITER_ELEMENT',
            element,
          },
          'WriterOverlayLayer placement',
        );

      if (result.changed) {
        setActiveWriterTool('select');
      }
    } catch {
      // The shared UI dispatch helper records the
      // durable failure. Keep the placement tool
      // active so the user can retry.
    }
  };

  return (
    <div
      data-writer-overlay-v2="true"
      data-page-number={pageNumber}
      aria-label={`Writer overlay v2 page ${pageNumber}`}
      data-overlay-notice="overlay only"
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;

        if (activeWriterTool === 'selectBoxCopy') {
          return;
        }

        if (canPlace && (activeWriterTool !== 'tableBox' || activeMode === 'write')) {
          void placeWriterElement(event);
          return;
        }

        dispatchWriterCommand({
          type: 'CLEAR_WRITER_SELECTION',
        });
      }}
      style={{
        position: 'absolute',
        inset: 0,
        width: size.width,
        height: size.height,
        // Only block pointer events during active placement tools.
        // In 'select' and 'selectBoxCopy' modes, pass events through to the
        // PDF text layer so native text selection continues to work.
        // Individual WriterRichElementBox children have explicit pointerEvents:'auto'
        // and remain interactive regardless of the container value.
        pointerEvents: activeMode === 'write' && canPlace
          ? 'auto'
          : 'none',
        // Writer boxes must be clickable above the selected native text frame in Write mode.
        zIndex: activeMode === 'write' ? 21 : 12,
        overflow: 'visible',
        cursor: canPlace ? 'crosshair' : 'default',
      }}
    >
      {activeMode === 'write' && pageNumber === 1 && !chipDismissed && (
        <div
          data-testid="writer-honesty-chip"
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            zIndex: 30,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: 'rgba(30,41,59,0.88)',
            color: '#f1f5f9',
            fontSize: 11,
            padding: '4px 10px 4px 8px',
            borderRadius: 6,
            pointerEvents: 'auto',
            userSelect: 'none',
            boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
          }}
        >
          <span>Writer adds overlay content — it does not edit existing PDF text</span>
          <button
            aria-label="Dismiss"
            onClick={() => {
              sessionStorage.setItem('writerHonestyChipDismissed', '1');
              setChipDismissed(true);
            }}
            style={{
              background: 'none',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              padding: '0 0 0 4px',
              fontSize: 13,
              lineHeight: 1,
            }}
          >
            ✕
          </button>
        </div>
      )}
      <SelectBoxCopyLayer
        pageNumber={pageNumber}
        viewport={viewport}
      />
      {elements.filter(element => !replaceSource || element.id !== story?.id).map((element) => (
        <WriterElementBox
          key={element.id}
          element={element}
          viewport={viewport}
          selected={selectedIds.includes(element.id)}
        />
      ))}
      {(story || (candidate && activeMode === 'write')) && (
        <WriterPdfFlowControls pageNumber={pageNumber} viewport={viewport} story={story} candidate={candidate}
          preview={pdfFlow?.flow} previewError={pdfFlow?.error} previewPending={pdfFlow?.pending} editEnabled={activeMode === 'write'}
          controlsVisible={activeMode === 'write' && !editingId} previewDraft={Boolean(pdfFlow?.draftOwner)} />
      )}
    </div>
  );
};
