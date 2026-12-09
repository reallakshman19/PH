import { readNativeSelectionSpans, primaryNativeSpans } from './nativeTextSelection';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck, Trash2 } from 'lucide-react';
import type {
  ExistingTextUiCapability,
  ExistingTextUiEvaluationInput,
} from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import { checkExistingTextCapability } from '@/adapters/pdf-text/existingTextAnalysisClient';
import { commitExistingTextDraft, saveExistingTextCorrection } from '@/core/existing-text/commitExistingTextDraft';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import {
  buildExistingTextPageInspection,
  createExistingTextDeleteIntent,
} from '@/core/existing-text/model';
import type { ExistingTextSpan, ExistingTextSpanStyleOverride } from '@/core/existing-text/types';
import {
  FREE_TEXT_FONTS, freeTextFace, isEditablePdfFontFamily, type EditablePdfFontFamily,
} from '@/core/annotations/freeTextTypography';
import { findParagraphForSpan } from '@/core/existing-text/paragraphClusterer';
import {
  detectTableGridsForPage,
  findTableCellForSpan,
} from '@/core/existing-text/tableCellDetector';
import type {
  DetectedTableCell,
  DetectedTableGrid,
} from '@/core/existing-text/tableCellTypes';
import type { ExistingTextParagraphBlock } from '@/core/existing-text/paragraphTypes';
import {
  snapRotationDegrees,
} from '@/core/existing-text/rotatedTextGeometry';
import type { ExistingTextAlign } from '@/core/existing-text/alignmentTypes';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { useToastStore } from '@/core/toast/store';

export interface InlineExistingTextEditorProps {
  pageNumber: number;
  pageId: string;
  sourceIndex: number;
  nativeSpan?: ExistingTextSpan;
  initialText: string;
  mode?: 'edit' | 'widen';
  bounds: {
    left: number;
    top: number;
    width: number;
    height: number;
    fontSize: number;
    rotationDegrees?: number;
  };
  workingBytes: Uint8Array | null;
  documentKey: string | null;
  onCommitSuccess: () => void;
  onCancel: () => void;
  onNavigateToSpan?: (span: ExistingTextSpan) => void;
}

function isKnownNotWider(capability: ExistingTextUiCapability | null | undefined): boolean {
  return capability?.status === 'native' && capability.nativeFit.letterSpacingReductionPt === undefined &&
    capability.nativeFit.projectedReplacementAdvancePt <= capability.nativeFit.observedAdvancePt + 0.01;
}

// Widen changes the selected native run, not a synthetic white-backed frame.
function canWiden(capability: ExistingTextUiCapability): boolean {
  return capability.status === 'native' &&
    (capability.nativeFit.expansionClearance === 'proved' || Boolean(capability.nativeFit.layoutAdvisory)) &&
    capability.nativeFit.letterSpacingReductionPt === undefined &&
    capability.nativeFit.projectedReplacementAdvancePt > capability.nativeFit.observedAdvancePt + 0.01;
}

interface DraftCheck {
  draft: ExistingTextUiEvaluationInput;
  controller: AbortController;
  result: Promise<ExistingTextUiCapability | null>;
}

export const InlineExistingTextEditor: React.FC<InlineExistingTextEditorProps> = ({
  pageNumber,
  pageId,
  sourceIndex,
  nativeSpan,
  initialText,
  mode = 'edit',
  bounds,
  workingBytes,
  documentKey,
  onCommitSuccess,
  onCancel,
  onNavigateToSpan,
}) => {
  const [text, setText] = useState(initialText);
  const [fontSize, setFontSize] = useState<number>(bounds.fontSize);
  const [fontFamily, setFontFamily] = useState<EditablePdfFontFamily | undefined>();
  const [isBold, setIsBold] = useState<boolean>(false);
  const [isItalic, setIsItalic] = useState<boolean>(false);
  const [textColor, setTextColor] = useState<string | null>(null);
  const [selectedAlignment, setAlign] = useState<ExistingTextAlign | null>(null);
  const [span, setSpan] = useState<ExistingTextSpan | null>(null);
  const [pageSpans, setPageSpans] = useState<readonly ExistingTextSpan[]>([]);
  const [paragraph, setParagraph] = useState<ExistingTextParagraphBlock | null>(null);
  const [tableCell, setTableCell] = useState<DetectedTableCell | null>(null);
  const [tableGrids, setTableGrids] = useState<readonly DetectedTableGrid[]>([]);
  const [isParagraphMode, setIsParagraphMode] = useState<boolean>(false);
  const [completedCheck, setCompletedCheck] = useState<{
    draft: ExistingTextUiEvaluationInput;
    capability: ExistingTextUiCapability;
  } | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitFailure, setCommitFailure] = useState<{
    draft: ExistingTextUiEvaluationInput;
    message: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeCheck = useRef<DraftCheck | null>(null);
  const addToast = useToastStore((state) => state.addToast);

  const defaultAlignment = tableCell?.suggestedAlignment ?? 'left';
  const align = selectedAlignment ?? defaultAlignment;
  const selectedFont = fontFamily ? FREE_TEXT_FONTS[freeTextFace(fontFamily)] : undefined;
  const styleCheckLabel = selectedFont ? `${selectedFont.label} (layout verified)` : 'Style override (clearance proved)';
  const hasAlignmentChange = align !== defaultAlignment;
  const hasStyleChange =
    Math.abs(fontSize - bounds.fontSize) > 0.1 ||
    fontFamily !== undefined ||
    isBold ||
    isItalic ||
    textColor !== null ||
    hasAlignmentChange;

  const styleOverride = React.useMemo<ExistingTextSpanStyleOverride | undefined>(() => {
    if (!hasStyleChange) return undefined;
    return {
      fontSizePt: Math.abs(fontSize - bounds.fontSize) > 0.1 ? fontSize : undefined,
      fontFamily,
      bold: isBold ? true : undefined,
      italic: isItalic ? true : undefined,
      colorHex: textColor ?? undefined,
      align: hasAlignmentChange ? align : undefined,
    };
  }, [hasStyleChange, fontSize, bounds.fontSize, fontFamily, isBold, isItalic, textColor, align, hasAlignmentChange]);

  const paragraphSourceText = paragraph?.lines.map((line) => line.text).join('\n');
  const paragraphLineCountMismatch = isParagraphMode && paragraph !== null &&
    text.split(/\r\n?|\n/u).length !== paragraph.lines.length;
  const isDirty = isParagraphMode
    ? text !== (paragraphSourceText ?? initialText)
    : text !== initialText || hasStyleChange;

  // 1. Resolve domain ExistingTextSpan from page items
  useEffect(() => {
    let active = true;
    const resolveSpan = async () => {
      if (!workingBytes || !documentKey) return;
      try {
        if (nativeSpan) {
          const spans = await readNativeSelectionSpans(workingBytes, { revisionId: documentKey, pageId, pageIndex: pageNumber - 1 });
          if (!active) return;
          const matched = spans.find(candidate => candidate.id === nativeSpan.id);
          if (!matched) return; // Never reinterpret a lost native owner as a displayed index.
          setSpan(matched);
          const layoutSpans = matched.nativeRow ? primaryNativeSpans(spans) : spans.filter(item => !item.nativeRow);
          setPageSpans(layoutSpans);
          const grids = detectTableGridsForPage(layoutSpans);
          setTableGrids(grids);
          setTableCell(findTableCellForSpan(matched, grids));
          return;
        }
        const lease = await PdfRendererAdapter.acquireDocument(workingBytes);
        try {
          const page = await lease.doc.getPage(pageNumber);
          try {
            const items = await PdfRendererAdapter.getPageExistingTextSourceItems(page);
            if (!active) return;
            const pageInspection = buildExistingTextPageInspection(
              {
                revisionId: documentKey,
                pageId,
                pageIndex: pageNumber - 1,
              },
              items,
            );
            const matched = pageInspection.spans.find((s) => s.sourceIndex === sourceIndex);
            if (matched && active) {
              setSpan(matched);
              setPageSpans(pageInspection.spans);
              const grids = detectTableGridsForPage(pageInspection.spans);
              setTableGrids(grids);
              setTableCell(findTableCellForSpan(matched, grids));
            }
          } finally {
            page.cleanup();
          }
        } finally {
          await lease.release();
        }
      } catch {
        // Fallback or cancelled
      }
    };

    void resolveSpan();
    return () => {
      active = false;
    };
  }, [workingBytes, documentKey, pageNumber, pageId, sourceIndex, nativeSpan]);

  // 2. Select text and focus input on mount or mode change
  useEffect(() => {
    if (isParagraphMode && textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.select();
    } else if (!isParagraphMode && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isParagraphMode]);

  const handleToggleParagraphMode = () => {
    if (!isParagraphMode) {
      if (!span) return;
      const p = paragraph ?? findParagraphForSpan(span, pageSpans.length > 0 ? pageSpans : [span]);
      setParagraph(p);
      setText(p.lines.map((line) => line.text).join('\n'));
      setIsParagraphMode(true);
    } else {
      setIsParagraphMode(false);
      setText(initialText);
    }
  };

  const draft = useMemo<ExistingTextUiEvaluationInput | null>(() => {
    if (isParagraphMode || !span || !workingBytes || !documentKey ||
        span.revisionId !== documentKey || !isDirty || text.trim() === '' ||
        span.id.startsWith('ocr-span-')) return null;
    return { pdfBytes: workingBytes, currentRevisionId: documentKey, span, replacementText: text, styleOverride };
  }, [isParagraphMode, span, workingBytes, documentKey, isDirty, text, styleOverride]);

  const checkDraft = useCallback((currentDraft: ExistingTextUiEvaluationInput): DraftCheck => {
    const previous = activeCheck.current;
    if (previous?.draft === currentDraft) return previous;
    previous?.controller.abort();
    const controller = new AbortController();
    const result = checkExistingTextCapability({ ...currentDraft, signal: controller.signal })
      .catch((error: unknown): ExistingTextUiCapability => ({
        status: 'unavailable',
        reasons: [error instanceof Error ? error.message : String(error)],
      }))
      .then((capability) => {
        if (controller.signal.aborted) return null;
        setCompletedCheck({ draft: currentDraft, capability });
        return capability;
      });
    const check = { draft: currentDraft, controller, result };
    activeCheck.current = check;
    return check;
  }, []);

  // A live check and Enter share the same promise. Superseded drafts cannot
  // publish their result or be committed.
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(() => checkDraft(draft), 120);
    return () => {
      clearTimeout(timer);
      if (activeCheck.current?.draft === draft) {
        activeCheck.current.controller.abort();
        activeCheck.current = null;
      }
    };
  }, [draft, checkDraft]);

  const effectiveCapability = draft && completedCheck?.draft === draft ? completedCheck.capability : null;
  const checking = Boolean(draft && !effectiveCapability);
  const widening = mode === 'widen';
  const currentCommitFailure = commitFailure?.draft === draft ? commitFailure.message : null;
  const canApply = !committing && Boolean(draft);

  // 4. Delete action
  const handleDeleteText = async () => {
    if (!workingBytes || !documentKey || !span || span.revisionId !== documentKey || committing) {
      return;
    }

    setCommitting(true);
    try {
      const deleteIntent = createExistingTextDeleteIntent(span, 'auto');
      const previous = completedCheck?.draft;
      const previousProvenance = previous?.span === span && previous.pdfBytes === workingBytes
        ? completedCheck?.capability.provenance
        : undefined;
      const provenance = previousProvenance ?? (await checkExistingTextCapability({
        pdfBytes: workingBytes,
        currentRevisionId: documentKey,
        span,
        replacementText: '',
      })).provenance;
      const result = await commandBus.execute({
        workingBytes,
        command: materializePdfCommand(
          {
            type: 'DELETE_EXISTING_TEXT',
            payload: {
              schemaVersion: 1,
              span,
              intent: deleteIntent,
              provenance,
              strategy: 'auto',
            },
          },
          'toolbar',
          documentKey,
        ),
      });

      if (!result.success) {
        addToast({
          type: 'error',
          title: 'Text deletion failed',
          message: result.error?.message ?? result.message,
        });
        return;
      }

      addToast({
        type: 'success',
        title: 'Text deleted',
        message: result.message,
      });
      onCommitSuccess();
    } catch (error) {
      addToast({
        type: 'error',
        title: 'Text deletion failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setCommitting(false);
    }
  };

  // 5. Commit action
  const handleCommit = async () => {
    if (committing) return;
    if (!isDirty) {
      onCancel();
      return true;
    }
    if (!workingBytes || !documentKey || !span || span.revisionId !== documentKey) {
      return;
    }

    if (text.trim() === '' && !isParagraphMode) {
      if (widening) return;
      await handleDeleteText();
      return;
    }

    // OCR-synthesized candidate path
    if (span.id.startsWith('ocr-span-')) {
      if (widening) return;
      setCommitting(true);
      try {
        const result = await commandBus.execute({
          workingBytes,
          command: materializePdfCommand(
            {
              type: 'CONVERT_OCR_TO_NATIVE_TEXT',
              payload: {
                schemaVersion: 1,
                pageIndex: span.pageIndex,
                pageId,
                intent: {
                  schemaVersion: 1,
                  sourceRevisionId: documentKey,
                  pageIndex: span.pageIndex,
                  pageId,
                  ocrBlockId: span.id.replace('ocr-span-', ''),
                  ocrLineIndices: [span.sourceIndex],
                  originalOcrText: initialText,
                  editedText: text,
                  targetBoundsPt: {
                    x: span.originPt.x,
                    y: span.originPt.y,
                    width: span.advanceWidthPt,
                    height: span.sourceHeightPt,
                  },
                  fontSizePt: fontSize,
                  fontFamily: 'Helvetica',
                  colorHex: textColor ?? '#000000',
                  backgroundColorHex: '#ffffff',
                },
              },
            },
            'toolbar',
            documentKey,
          ),
        });

        if (!result.success) {
          addToast({
            type: 'error',
            title: 'OCR reconciliation failed',
            message: result.error?.message ?? result.message,
          });
          return;
        }

        addToast({
          type: 'success',
          title: 'OCR text converted',
          message: 'Converted OCR text to native vector PDF text.',
        });
        onCommitSuccess();
        return true;
      } catch (err) {
        addToast({
          type: 'error',
          title: 'OCR reconciliation failed',
          message: err instanceof Error ? err.message : String(err),
        });
        return;
      } finally {
        setCommitting(false);
      }
    }

    // Keep each original line at its current position and font.
    if (isParagraphMode && paragraph) {
      const owner = captureDocumentMutationOwner();
      setCommitting(true);
      try {
        const result = await commandBus.execute({
          workingBytes,
          command: materializePdfCommand(
            {
              type: 'REPLACE_EXISTING_PARAGRAPH',
              payload: {
                schemaVersion: 1,
                paragraph,
                intent: {
                  schemaVersion: 1,
                  paragraphId: paragraph.paragraphId,
                  pageIndex: paragraph.pageIndex,
                  originalText: paragraph.fullText,
                  replacementText: text,
                  layoutMode: 'preserve-source-lines',
                },
              },
            },
            'toolbar',
            documentKey,
          ),
        });

        if (!result.success) {
          if (result.error?.code === 'CANCELLED' || result.error?.code === 'STALE_DOCUMENT' || result.mutated) {
            throw new Error(result.error?.message ?? result.message);
          }
          const saved = await saveExistingTextCorrection(owner, paragraph.lines[0].span, text, styleOverride, result.error?.message ?? result.message);
          addToast({ type: 'info', title: 'Editable paragraph correction saved', message: saved.message });
          onCommitSuccess();
          return true;
        }

        addToast({
          type: 'success',
          title: 'Paragraph updated in place',
          message: result.message,
        });
        onCommitSuccess();
      } catch (error) {
        addToast({
          type: 'error',
          title: 'Paragraph edit failed',
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setCommitting(false);
      }
      return;
    }

    // Single-span mutation path
    if (!draft) return;

    setCommitFailure(null);
    setCommitting(true);
    try {
      const owner = captureDocumentMutationOwner();
      const check = checkDraft(draft);
      const capability = await check.result;
      if (check.controller.signal.aborted || (widening && isKnownNotWider(capability))) return;
      const result = await commitExistingTextDraft({ ...draft, signal: check.controller.signal }, capability, owner);
      addToast({
        type: result.strategy === 'editable-correction' ? 'info' : 'success',
        title: result.strategy === 'editable-correction' ? 'Editable correction saved' :
          result.strategy === 'native' ? 'Text replaced natively' : 'Text reconstructed',
        message: result.message,
      });
      onCommitSuccess();
      return true;
    } catch (error) {
      setCommitFailure({ draft, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setCommitting(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab' && tableCell && tableGrids.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const currentGrid = tableGrids.find((g) => g.tableId === tableCell.tableId);
      if (currentGrid && onNavigateToSpan) {
        const nextCol = event.shiftKey ? tableCell.columnIndex - 1 : tableCell.columnIndex + 1;
        let targetRow = tableCell.rowIndex;
        let targetCol = nextCol;

        if (targetCol >= currentGrid.colCount) {
          targetCol = 0;
          targetRow = (targetRow + 1) % currentGrid.rowCount;
        } else if (targetCol < 0) {
          targetCol = currentGrid.colCount - 1;
          targetRow = (targetRow - 1 + currentGrid.rowCount) % currentGrid.rowCount;
        }

        const targetCell = currentGrid.cells.find(
          (c) => c.rowIndex === targetRow && c.columnIndex === targetCol,
        );
        if (targetCell && targetCell.spanIds.length > 0) {
          const targetSpan = pageSpans.find((s) => s.id === targetCell.spanIds[0]);
          if (targetSpan) {
            void handleCommit().then(applied => {
              if (applied) onNavigateToSpan(targetSpan);
            });
            return;
          }
        }
      }
      void handleCommit();
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      void handleCommit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      void handleCommit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  const minWidth = Math.max(bounds.width + 12, 80);
  const height = Math.max(bounds.height + 6, 24);
  const isNearTop = bounds.top < 32;

  const rotationDegrees = snapRotationDegrees(span?.rotationDegrees ?? bounds.rotationDegrees ?? 0);
  const isRotated = Math.abs(rotationDegrees) > 0.5 && Math.abs(rotationDegrees - 360) > 0.5;

  const editorWidth = isParagraphMode && paragraph
    ? Math.max(minWidth, paragraph.columnWidthPt + 16)
    : minWidth;
  const editorHeight = isParagraphMode && paragraph
    ? Math.max(height * 2, paragraph.boundsPt.height + 24, 70)
    : height;

  return (
    <div
      data-testid="inline-existing-text-editor"
      className={`pointer-events-auto absolute z-30 ${tableCell ? 'ring-1 ring-dashed ring-indigo-500/80 rounded' : ''}`}
      style={{
        left: isRotated ? bounds.left : bounds.left - 4,
        top: isRotated ? bounds.top : bounds.top - 3,
        width: editorWidth,
        height: editorHeight,
        transform: isRotated ? `rotate(${-rotationDegrees}deg)` : undefined,
        transformOrigin: isRotated ? '0% 0%' : undefined,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* Floating Style Controls Strip */}
      <div
        data-testid="inline-format-strip"
        className={`absolute ${isNearTop ? 'top-full mt-1' : '-top-7'} left-0 flex items-center gap-1 rounded bg-slate-900/90 px-1.5 py-0.5 text-white shadow-md backdrop-blur text-[11px] select-none pointer-events-auto`}
        style={{
          zIndex: 50,
          transform: isRotated ? `rotate(${rotationDegrees}deg)` : undefined,
          transformOrigin: isRotated ? '0% 0%' : undefined,
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(event) => {
          if (!(event.target instanceof Element && event.target.closest('select'))) event.preventDefault();
        }}
      >
        {widening ? (
          <span className="px-1.5 py-0.5">Widen native text · Enter to apply</span>
        ) : (
          <>
        <button
          type="button"
          data-testid="inline-paragraph-mode-toggle"
          title={isParagraphMode ? 'Switch to single-line mode' : 'Edit paragraph in place'}
          className={`h-5 px-1.5 rounded flex items-center justify-center font-serif text-xs transition-colors ${
            isParagraphMode ? 'bg-blue-600 text-white font-bold' : 'hover:bg-slate-700 text-slate-300'
          }`}
          onClick={handleToggleParagraphMode}
          disabled={!span || committing}
        >
          ¶
        </button>
        {isParagraphMode && (
          <button
            type="button"
            data-testid="inline-commit-button"
            title="Commit Paragraph (Ctrl+Enter)"
            className="h-5 px-1.5 rounded flex items-center justify-center bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs"
            onClick={() => void handleCommit()}
            disabled={committing || !isDirty}
          >
            ✓
          </button>
        )}
        {!isParagraphMode && (
          <>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <select
              aria-label="Font family"
              title="Font family"
              className="h-5 max-w-36 rounded border border-slate-600 bg-slate-900 px-1 text-[11px] text-slate-100"
              value={fontFamily ?? ''}
              disabled={!span || committing}
              onChange={(event) => {
                const family = event.target.value;
                setFontFamily(isEditablePdfFontFamily(family) ? family : undefined);
                inputRef.current?.focus();
              }}
            >
              <option value="">Original font</option>
              {Object.values(FREE_TEXT_FONTS).map((font) => (
                <option key={font.pdf} value={font.pdf}>{font.label}</option>
              ))}
            </select>
            <button
              type="button"
              data-testid="inline-bold-toggle"
              title="Bold"
              className={`h-5 w-5 rounded font-bold flex items-center justify-center transition-colors ${
                isBold ? 'bg-blue-600 text-white' : 'hover:bg-slate-700 text-slate-300'
              }`}
              onClick={() => setIsBold(!isBold)}
            >
              B
            </button>
            <button
              type="button"
              data-testid="inline-italic-toggle"
              title="Italic"
              className={`h-5 w-5 rounded italic flex items-center justify-center transition-colors ${
                isItalic ? 'bg-blue-600 text-white' : 'hover:bg-slate-700 text-slate-300'
              }`}
              onClick={() => setIsItalic(!isItalic)}
            >
              I
            </button>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <button
              type="button"
              data-testid="inline-size-minus"
              title="Decrease font size"
              className="h-5 w-5 rounded flex items-center justify-center hover:bg-slate-700 text-slate-300"
              onClick={() => setFontSize((s) => Math.max(6, Math.round(s - 1)))}
            >
              -
            </button>
            <span className="min-w-[28px] text-center font-mono text-[10px] text-slate-200">
              {fontSize.toFixed(0)}pt
            </span>
            <button
              type="button"
              data-testid="inline-size-plus"
              title="Increase font size"
              className="h-5 w-5 rounded flex items-center justify-center hover:bg-slate-700 text-slate-300"
              onClick={() => setFontSize((s) => Math.min(72, Math.round(s + 1)))}
            >
              +
            </button>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <button
              type="button"
              data-testid="inline-color-black"
              title="Black text"
              className={`h-3.5 w-3.5 rounded-full border transition-transform ${
                textColor === '#000000' || textColor === '#111827' ? 'border-white scale-110 ring-1 ring-white/50' : 'border-slate-500'
              } bg-[#000000]`}
              onClick={() => setTextColor((c) => (c === '#000000' ? null : '#000000'))}
            />
            <button
              type="button"
              data-testid="inline-color-blue"
              title="Blue text"
              className={`h-3.5 w-3.5 rounded-full border transition-transform ${
                textColor === '#2563eb' ? 'border-white scale-110 ring-1 ring-white/50' : 'border-slate-500'
              } bg-[#2563eb]`}
              onClick={() => setTextColor((c) => (c === '#2563eb' ? null : '#2563eb'))}
            />
            <button
              type="button"
              data-testid="inline-color-red"
              title="Red text"
              className={`h-3.5 w-3.5 rounded-full border transition-transform ${
                textColor === '#dc2626' ? 'border-white scale-110 ring-1 ring-white/50' : 'border-slate-500'
              } bg-[#dc2626]`}
              onClick={() => setTextColor((c) => (c === '#dc2626' ? null : '#dc2626'))}
            />
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <button
              type="button"
              data-testid="inline-align-left"
              title="Align Left"
              className={`h-5 w-5 rounded flex items-center justify-center font-mono text-[10px] transition-colors ${
                align === 'left' ? 'bg-blue-600 text-white font-bold' : 'hover:bg-slate-700 text-slate-300'
              }`}
              onClick={() => setAlign('left')}
            >
              L
            </button>
            <button
              type="button"
              data-testid="inline-align-center"
              title="Align Center"
              className={`h-5 w-5 rounded flex items-center justify-center font-mono text-[10px] transition-colors ${
                align === 'center' ? 'bg-blue-600 text-white font-bold' : 'hover:bg-slate-700 text-slate-300'
              }`}
              onClick={() => setAlign('center')}
            >
              C
            </button>
            <button
              type="button"
              data-testid="inline-align-right"
              title="Align Right"
              className={`h-5 w-5 rounded flex items-center justify-center font-mono text-[10px] transition-colors ${
                align === 'right' ? 'bg-blue-600 text-white font-bold' : 'hover:bg-slate-700 text-slate-300'
              }`}
              onClick={() => setAlign('right')}
            >
              R
            </button>
          </>
        )}
        {tableCell && (
          <>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <span
              data-testid="inline-table-cell-indicator"
              className="h-5 px-1.5 rounded flex items-center justify-center font-mono text-[10px] bg-indigo-900/80 text-indigo-200 border border-indigo-700/50"
              title={`Table Cell Row ${tableCell.rowIndex + 1}, Column ${tableCell.columnIndex + 1}`}
            >
              R{tableCell.rowIndex + 1}:C{tableCell.columnIndex + 1}
            </span>
          </>
        )}
        {isRotated && (
          <>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <span
              data-testid="inline-rotation-indicator"
              className="h-5 px-1.5 rounded flex items-center justify-center font-mono text-[10px] bg-amber-900/80 text-amber-200 border border-amber-700/50"
              title={`Rotated Text: ${rotationDegrees}°`}
            >
              ⟳ {rotationDegrees}°
            </span>
          </>
        )}
        {!isParagraphMode && (
          <>
            <span className="mx-0.5 h-3 w-px bg-slate-700" />
            <button
              type="button"
              data-testid="inline-delete-text-btn"
              title="Delete Text"
              className="h-5 w-5 rounded flex items-center justify-center hover:bg-red-700/80 text-red-300 transition-colors"
              onClick={() => void handleDeleteText()}
              disabled={committing}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </>
        )}
          </>
        )}
      </div>

      {isParagraphMode ? (
        <textarea
          ref={textareaRef}
          data-testid="inline-existing-text-textarea"
          className="h-full w-full resize-none rounded border-2 border-blue-500 bg-white p-1.5 font-sans shadow-md outline-none dark:border-blue-400 dark:bg-slate-900 dark:text-slate-100"
          wrap="off"
          style={{
            fontSize: Math.max(bounds.fontSize, 11),
            lineHeight: `${Math.max(bounds.fontSize * 1.3, 14)}px`,
          }}
          value={text}
          disabled={committing}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
        />
      ) : (
        <input
          ref={inputRef}
          data-testid="inline-existing-text-input"
          aria-label={widening ? 'Wider replacement text' : 'Replacement text'}
          type="text"
          className={`h-full w-full rounded border-2 border-blue-500 bg-white px-1.5 font-sans shadow-md outline-none dark:border-blue-400 dark:bg-slate-900 dark:text-slate-100 ${
            isBold ? 'font-bold' : ''
          } ${isItalic ? 'italic' : ''}`}
          style={{
            fontFamily: selectedFont?.css,
            fontSize: Math.max(fontSize, 11),
            lineHeight: `${height}px`,
            color: textColor ?? undefined,
            textAlign: align === 'justify' ? 'left' : align,
          }}
          value={text}
          disabled={committing}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            if (!isDirty && !event.currentTarget.parentElement?.contains(event.relatedTarget)) {
              onCancel();
            }
          }}
        />
      )}

      {/* Live Badge Feedback */}
      {isDirty && (
        <div
          data-testid="inline-existing-text-badge"
          className={`absolute left-0 ${isNearTop ? 'top-full mt-8' : 'top-full mt-1'} flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium shadow-lg`}
          style={{
            zIndex: 40,
          }}
        >
          {checking || committing ? (
            <div className="flex items-center gap-1 rounded bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900 px-2 py-0.5">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span role="status">{checking ? 'Checking fit…' : 'Applying edit…'}</span>
            </div>
          ) : currentCommitFailure ? (
            <div className="flex w-max max-w-[min(24rem,70vw)] items-start gap-1 rounded bg-red-700 px-2 py-1 text-white" role="alert">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="whitespace-normal">Edit not applied. {currentCommitFailure}</span>
            </div>
          ) : isParagraphMode && paragraph ? (
            paragraphLineCountMismatch ? (
              <div className="flex items-start gap-1 rounded bg-amber-600 px-2 py-0.5 text-white" role="status">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="w-max max-w-[min(24rem,70vw)] whitespace-normal">
                  Paragraph will reflow within its column. Review the surrounding layout after applying.
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-1 rounded bg-emerald-600 text-white px-2 py-0.5">
                <CheckCircle2 className="h-3 w-3" />
                <span>Keep original line positions</span>
                <kbd className="ml-1 rounded bg-emerald-800/80 px-1 text-[9px] font-mono">Ctrl+↵ Enter</kbd>
              </div>
            )
          ) : widening && effectiveCapability && !canWiden(effectiveCapability) && effectiveCapability.status !== 'unavailable' ? (
            <div className="flex w-max max-w-[min(24rem,70vw)] items-start gap-1 rounded bg-amber-700 px-2 py-0.5 text-white" role="status">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="whitespace-normal">
                {isKnownNotWider(effectiveCapability)
                  ? 'Enter text wider than the current line.'
                  : 'Review width and surrounding content; Apply remains available.'}
              </span>
            </div>
          ) : effectiveCapability?.status === 'native' ? (
            <div className="flex items-center gap-1 rounded bg-emerald-600 text-white px-2 py-0.5">
              <CheckCircle2 className="h-3 w-3" />
              <span>
                {effectiveCapability.nativeFit.layoutAdvisory ? effectiveCapability.nativeFit.layoutAdvisory
                   : effectiveCapability.nativeFit.atomicFragmentCount ? `Fits across ${effectiveCapability.nativeFit.atomicFragmentCount} fragments`
                  : effectiveCapability.nativeFit.bundledDigitFallback ? 'Fits using a substitute font for this digit'
                  : effectiveCapability.nativeFit.matchingEmbeddedDigit ? 'Fits using a matching embedded digit'
                  : effectiveCapability.nativeFit.letterSpacingReductionPt !== undefined
                  ? 'Fits with tighter letter spacing'
                  : `${widening ? 'Widening fits' : 'Fits'} (${effectiveCapability.nativeFit.projectedReplacementAdvancePt.toFixed(1)}pt)`}
              </span>
              <button type="button" onClick={() => void handleCommit()} disabled={!canApply}
                className="ml-1 rounded bg-emerald-800/80 px-1 text-[10px] hover:bg-emerald-900">
                Apply (Enter)
              </button>
            </div>
          ) : effectiveCapability?.status === 'fallback-proved' ? (
            <div className="flex items-center gap-1 rounded bg-amber-600 text-white px-2 py-0.5">
              <ShieldCheck className="h-3 w-3" />
              <span>
                {effectiveCapability.fallbackReason === 'SUBSET_GLYPH_SUBSTITUTION'
                  ? `Subset fallback: ${effectiveCapability.substituteFontName ?? 'Helvetica'} (proved)`
                  : effectiveCapability.fallbackReason === 'STYLE_OVERRIDE'
                  ? styleCheckLabel
                  : 'Overflows (clearance proved)'}
              </span>
              <kbd className="ml-1 rounded bg-amber-800/80 px-1 text-[9px] font-mono">↵ Enter</kbd>
            </div>
          ) : effectiveCapability?.status === 'unavailable' ? (
            <div
              className="flex w-max max-w-[min(24rem,70vw)] items-start gap-1 rounded bg-rose-600 px-2 py-0.5 text-white"
              title={effectiveCapability.reasons.at(-1)}
              role="status"
            >
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="whitespace-normal">
                {effectiveCapability.nativeFit?.status === 'unmeasurable' &&
                effectiveCapability.nativeFit.reason === 'MISSING_SUBSET_GLYPHS' &&
                effectiveCapability.nativeFit.missingCharacters &&
                effectiveCapability.nativeFit.missingCharacters.length > 0
                  ? `Missing glyph: ${effectiveCapability.nativeFit.missingCharacters.join(', ')}`
                  : (
                    <>
                      Native rewrite not resolved. Apply retains an editable correction.
                      {effectiveCapability.reasons.at(-1) && (
                        <span className="block">{effectiveCapability.reasons.at(-1)}</span>
                      )}
                    </>
                  )}
              </span>
              <button type="button" disabled={!canApply} onClick={() => void handleCommit()}
                className="ml-1 rounded bg-rose-800/80 px-1 text-[10px]">Apply correction</button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
