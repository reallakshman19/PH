import { formatWriterFooter, writerFooterAppearance, WRITER_FOOTER_BOTTOM } from '@/core/writer-v2/writerRunningFooter';
import React from 'react';
import type { WriterDocumentMetaV2 } from '@/core/writer-v2/types';
import {
  viewportToPdfPoint,
} from '@/core/writer-v2/coordinateTransform';
import {
  createWriterBlankPageLayout,
} from '@/core/writer-v2/writerBlankDocumentLayout';
import { getVisibleWriterElements } from '@/core/writer-v2/writerCommandStore';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { createWriterElementFromPlacement } from '@/core/writer-v2/writerPlacement';
import { shouldWriterOverlayCapturePlacement } from '@/core/writer-v2/writerToolPolicy';
import { useEditorStore } from '@/core/editor/store';
import { WriterBlankFlowCanvas } from './WriterBlankFlowCanvas';
import type { BlankWriterFlowPreview } from '@/core/writer-v2/export/blankWriterFlowPreview';
import { WriterElementBox } from './WriterElementBox';
import { normalizeWriterRunningHeader, writerHeaderAppearance, writerHeaderBounds, WRITER_HEADER_TOP, WRITER_HEADER_FONT_SIZE, WRITER_HEADER_RULE_Y, WRITER_HEADER_RULE_COLOR, WRITER_HEADER_FONT_FAMILY } from '@/core/writer-v2/writerRunningHeader';
import { WriterPageTemplateBackground } from './WriterPageTemplateBackground';

export interface WriterBlankPageCanvasProps {
  pageIndex: number;
  documentMeta?: WriterDocumentMetaV2 | null;
  scale?: number;
  showMarginGuides?: boolean;
  className?: string;
  flow?: BlankWriterFlowPreview | null;
}

export const WriterBlankPageCanvas: React.FC<WriterBlankPageCanvasProps> = ({
  pageIndex,
  documentMeta: documentMetaProp,
  scale = 1,
  showMarginGuides = true,
  className,
  flow,
}) => {
  const activeMode = useEditorStore((state) => state.activeMode);
  const storeDocumentMeta = useWriterV2Store((state) => state.documentMeta);
  const allElements = useWriterV2Store((state) => state.elements);
  const editingId = useWriterV2Store(state => state.editingId);
  const selectedIds = useWriterV2Store((state) => state.selectedIds);
  const activeWriterTool = useWriterV2Store((state) => state.activeWriterTool);
  const dispatchWriterCommand = useWriterV2Store((state) => state.dispatchWriterCommand);
  const setActiveWriterTool = useWriterV2Store((state) => state.setActiveWriterTool);

  const documentMeta = documentMetaProp ?? storeDocumentMeta;

  const layout = React.useMemo(() => {
    if (!documentMeta || documentMeta.mode !== 'blankDocument') {
      return null;
    }

    return createWriterBlankPageLayout({
      pageSetup: documentMeta.pageSetup,
      scale,
    });
  }, [documentMeta, scale]);

  const elements = React.useMemo(
    () => getVisibleWriterElements({
      elements: allElements,
      selectedIds: [],
      activeId: null,
      undoStack: [],
      redoStack: [],
      dirty: false,
    }, pageIndex),
    [allElements, pageIndex],
  );

  if (!documentMeta || documentMeta.mode !== 'blankDocument' || !layout) {
    return null;
  }

  const placeWriterElement = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clickPoint = viewportToPdfPoint(
      {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      },
      layout.viewport,
    );

    const maxZIndex = allElements.reduce(
      (max, element) => Math.max(max, element.style.zIndex),
      0,
    );

    const element = createWriterElementFromPlacement({
      tool: activeWriterTool,
      documentFingerprint: documentMeta.documentFingerprint,
      pageIndex,
      clickPoint,
      pageBounds: layout.pageBounds,
      zIndex: maxZIndex + 1,
      allowLegacyPlacement: true,
    });

    if (!element) {
      return;
    }

    dispatchWriterCommand({
      type: 'ADD_WRITER_ELEMENT',
      element,
    });

    setActiveWriterTool('select');
  };

  const isPlacementTool = shouldWriterOverlayCapturePlacement(activeWriterTool, {
    allowLegacyPlacement: true,
  });
  const canPlace = activeMode === 'write' && isPlacementTool && pageIndex < documentMeta.pageCount;
  const header = normalizeWriterRunningHeader(documentMeta.pageSetup.runningHeader);
  const headerAppearance = writerHeaderAppearance(documentMeta.pageSetup);
  const headerBounds = writerHeaderBounds(documentMeta.pageSetup);
  const pageScale = layout.viewport.scale;
  const footerText = formatWriterFooter(documentMeta.pageSetup, pageIndex, flow?.pageCount ?? documentMeta.pageCount);
  const footerAppearance = writerFooterAppearance(documentMeta.pageSetup);

  return (
    <div
      className={className}
      data-testid="writer-blank-page-canvas"
      data-writer-blank-page="true"
      data-page-index={pageIndex}
      aria-label={`Writer blank document page ${pageIndex + 1}`}
      style={{
        position: 'relative',
        width: layout.cssWidth,
        height: layout.cssHeight,
        background: documentMeta.pageSetup.backgroundColor ?? '#ffffff',
        boxShadow: '0 10px 30px rgba(15,23,42,0.18)',
        overflow: 'visible',
        cursor: canPlace ? 'crosshair' : 'default',
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }

        if (canPlace) {
          placeWriterElement(event);
          return;
        }

        dispatchWriterCommand({
          type: 'CLEAR_WRITER_SELECTION',
        });
      }}
    >
      <WriterPageTemplateBackground
        pageSetup={documentMeta.pageSetup}
        pageIndex={pageIndex}
        scale={scale}
      />

      {header && (
        <div
          data-testid="writer-running-header"
          title={header}
          style={{
            position: 'absolute', pointerEvents: 'none',
            left: headerBounds.left * pageScale, width: headerBounds.width * pageScale,
            top: WRITER_HEADER_TOP * pageScale, height: (WRITER_HEADER_RULE_Y - WRITER_HEADER_TOP) * pageScale,
            borderBottom: headerAppearance.rule ? `${0.75 * pageScale}px solid ${headerAppearance.ruleColor}` : undefined,
            textAlign: headerAppearance.alignment,
            color: WRITER_HEADER_RULE_COLOR, fontFamily: WRITER_HEADER_FONT_FAMILY,
            fontSize: WRITER_HEADER_FONT_SIZE * pageScale, lineHeight: 1.25,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}
        >
          {header}
        </div>
      )}

      {footerText && (
        <div data-testid="writer-running-footer" title={footerText} style={{
          position: 'absolute', pointerEvents: 'none',
          left: headerBounds.left * pageScale, width: headerBounds.width * pageScale,
          bottom: WRITER_FOOTER_BOTTOM * pageScale, textAlign: footerAppearance.alignment,
          color: WRITER_HEADER_RULE_COLOR, fontFamily: WRITER_HEADER_FONT_FAMILY,
          fontSize: WRITER_HEADER_FONT_SIZE * pageScale, lineHeight: 1.25,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }}>{footerText}</div>
      )}

      {showMarginGuides ? (
        <div
          data-testid="writer-blank-page-margin-guide"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: layout.marginGuideCss.left,
            top: layout.marginGuideCss.top,
            width: layout.marginGuideCss.width,
            height: layout.marginGuideCss.height,
            border: '1px dashed rgba(59,130,246,0.45)',
            pointerEvents: 'none',
            boxSizing: 'border-box',
          }}
        />
      ) : null}

      {flow && <WriterBlankFlowCanvas flow={flow} pageIndex={pageIndex} viewport={layout.viewport} pageCount={flow.pageCount} />}
      {elements.filter(element => element.id !== flow?.story.id || editingId === element.id).map((element) => (
        <WriterElementBox
          key={element.id}
          element={element}
          viewport={layout.viewport}
          selected={selectedIds.includes(element.id)}
        />
      ))}
    </div>
  );
};
