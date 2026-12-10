import type { ExistingTextUiCapability, ExistingTextUiEvaluationInput } from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import { checkExistingTextCapability } from '@/adapters/pdf-text/existingTextAnalysisClient';
import { isOperationCancelledError, throwIfAborted } from '@/core/cancellation/operationCancellation';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { captureDocumentMutationOwner, assertDocumentMutationOwner, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import type { ExistingTextSpan, ExistingTextSpanStyleOverride } from './types';
import { findParagraphForSpan } from './paragraphClusterer';

export type ExistingTextCommitOutcome = {
  strategy: 'native' | 'reconstructed' | 'editable-correction';
  message: string;
};

export interface ExistingTextCorrectionPlacement {
  point?: { x: number; y: number };
  widthPt?: number;
}

/** Place a correction adjacent to the source rather than masking unknown paint. */
export function correctionRect(span: ExistingTextSpan, text: string,
  page: { width: number; height: number; x?: number; y?: number }, fontSize = span.fontSizePt, placement?: ExistingTextCorrectionPlacement) {
  const size = Math.max(6, Number.isFinite(fontSize) ? fontSize : 12);
  const x0 = page.x ?? 0, y0 = page.y ?? 0;
  const preferredWidth = placement?.widthPt && Number.isFinite(placement.widthPt)
    ? Math.max(36, placement.widthPt) : Math.max(80, Number.isFinite(span.advanceWidthPt)?span.advanceWidthPt:0, Math.min(340, text.length * size * 0.62 + 12));
  const width = Math.min(page.width, preferredWidth);
  const lineCount = text.split(/\r\n?|\n/u).reduce((sum, line) =>
    sum + Math.max(1, Math.ceil(line.length * size * 0.55 / Math.max(1, width - 12))), 0);
  const preferredHeight = Math.max(28, lineCount * size * 1.35 + 12);
  const height = Math.min(page.height, preferredHeight);
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, Math.max(0, max)));
  const below = span.originPt.y - height - Math.max(6, size * 0.4);
  const above = span.originPt.y + Math.max(size, span.sourceHeightPt) + 6;
  const requested=placement?.point;
  const desiredX=requested&&Number.isFinite(requested.x)?requested.x:span.originPt.x;
  const desiredY=requested&&Number.isFinite(requested.y)?requested.y:below>=y0?below:above;
  return {
    x: x0 + clamp(desiredX - x0, page.width - width),
    y: y0 + clamp(desiredY - y0, page.height - height),
    width, height, mayClip: preferredHeight > page.height,
  };
}

/** Reuse Writer's durable command/history/export model. The original PDF
 * remains intact and the correction remains separately editable. */
export async function saveExistingTextCorrection(
  owner: DocumentMutationOwner, span: ExistingTextSpan, replacementText: string,
  style?: ExistingTextSpanStyleOverride, reason?: string, signal?: AbortSignal, placement?: ExistingTextCorrectionPlacement,
): Promise<ExistingTextCommitOutcome> {
  throwIfAborted(signal, 'retain PDF text correction');
  assertDocumentMutationOwner(owner);
  const page = owner.session.pageGraph?.pages[span.pageIndex];
  if (!page || page.pageId !== span.pageId || owner.session.documentKey !== span.revisionId ||
      !replacementText.trim() || ![span.originPt.x, span.originPt.y, page.width, page.height].every(Number.isFinite)) {
    throw new Error('The correction draft is retained in the editor; the selected page is no longer available.');
  }
  const [{ useWriterV2Store }, { createTextCalloutElement }, { pdfLib }] = await Promise.all([
    import('@/core/writer-v2/writerV2Store'), import('@/core/writer-v2/writerElementFactory'),
    import('@/core/pdf/lazyPdfLib'),
  ]);
  let bounds: { width: number; height: number; x?: number; y?: number } = page;
  if (owner.session.workingBytes) {
    try {
      const { PDFDocument } = await pdfLib();
      const document = await PDFDocument.load(owner.session.workingBytes, { updateMetadata: false });
      const pdfPage = document.getPage(span.pageIndex);
      const media = pdfPage.getMediaBox(), crop = pdfPage.getCropBox();
      const x = Math.max(crop.x, media.x), y = Math.max(crop.y, media.y);
      const width = Math.min(crop.x + crop.width, media.x + media.width) - x;
      const height = Math.min(crop.y + crop.height, media.y + media.height) - y;
      if (width > 0 && height > 0) bounds = { x, y, width, height };
    } catch {
      // The current page graph still gives a usable fallback placement.
    }
  }
  throwIfAborted(signal, 'retain PDF text correction');
  assertDocumentMutationOwner(owner);
  const { mayClip, ...rect } = correctionRect(span, replacementText, bounds, style?.fontSizePt, placement);
  const result = await useWriterV2Store.getState().dispatchWriterCommandDurableLatest(state => {
    throwIfAborted(signal, 'retain PDF text correction');
    assertDocumentMutationOwner(owner);
    if (state.currentDocumentFingerprint && state.currentDocumentFingerprint !== span.revisionId) {
      throw new Error('The Writer document changed. The correction draft was retained.');
    }
    const element = createTextCalloutElement({
      documentFingerprint: span.revisionId,
      pageIndex: span.pageIndex, anchorPoint: span.originPt,
      rect, text: replacementText,
      zIndex: state.elements.reduce((z, e) => Math.max(z, e.style.zIndex + 1), 100),
    });
    element.pageId = span.pageId;
    element.style = { ...element.style, fontSize: style?.fontSizePt ?? Math.max(6, span.fontSizePt),
      fontFamily: style?.fontFamily, textColor: style?.colorHex ?? '#000000', backgroundColor: 'transparent', padding: 4 };
    return { type: 'ADD_WRITER_ELEMENT', element };
  });
  if (!result.changed) throw new Error(result.reason || 'Could not retain the editable correction.');
  return { strategy: 'editable-correction',
    message: 'Saved as an editable Writer correction. Original PDF text remains visible and searchable.' +
      (placement?.point && (rect.x !== placement.point.x || rect.y !== placement.point.y)
        ? ' The copy was kept inside the visible page.' : '') +
      (mayClip ? ' The full draft is editable; it may not all fit inside this page.' : '') +
      (reason ? ' ' + reason : '') };
}

/** Only reuse an assessment of this exact draft, never a previous preview. */
function matchesDraft(input: ExistingTextUiEvaluationInput, capability?: ExistingTextUiCapability | null): boolean {
  const intent = capability?.intent;
  if (!intent || intent.sourceRevisionId !== input.currentRevisionId ||
      intent.pageId !== input.span.pageId || intent.spanId !== input.span.id ||
      intent.sourceIndex !== input.span.sourceIndex || intent.expectedText !== input.span.text ||
      intent.replacementText !== input.replacementText) return false;

  const expectedStyle = input.styleOverride;
  const checkedStyle = intent.styleOverride;
  const styleKeys = ['fontSizePt', 'colorHex', 'bold', 'italic', 'fontFamily', 'align',
    'horizontalScalePercent', 'letterSpacingPt'] as const;
  if (styleKeys.some(key => expectedStyle?.[key] !== checkedStyle?.[key])) return false;

  const expectedRegion = input.regionReflow;
  const checkedRegion = intent.regionReflow;
  if (!expectedRegion || !checkedRegion) return expectedRegion === checkedRegion;
  const rows = expectedRegion.followingRows ?? [];
  const checkedRows = checkedRegion.followingRows ?? [];
  return expectedRegion.widthPt === checkedRegion.widthPt && expectedRegion.heightPt === checkedRegion.heightPt &&
    rows.length === checkedRows.length && rows.every((row, index) => row === checkedRows[index]);
}

type TextCommand = Parameters<typeof commandBus.execute>[0]['command'];

/** One Apply route, not a separate qualification step. */
export async function commitExistingTextDraft(
  input: ExistingTextUiEvaluationInput, capability?: ExistingTextUiCapability | null,
  owner = captureDocumentMutationOwner(),
): Promise<ExistingTextCommitOutcome> {
  const assertCurrent = () => {
    throwIfAborted(input.signal, 'apply existing PDF text');
    assertDocumentMutationOwner(owner);
  };
  assertCurrent();
  if (owner.session.documentKey !== input.currentRevisionId || input.span.revisionId !== input.currentRevisionId) {
    throw new Error('The document changed before Apply. The edit draft was retained.');
  }

  let assessment = matchesDraft(input, capability) ? capability : undefined;
  let reason: string | undefined;
  try { assessment ??= await checkExistingTextCapability(input); }
  catch (error) {
    if (isOperationCancelledError(error)) throw error;
    assertCurrent();
    reason = error instanceof Error ? error.message : String(error);
  }
  assertCurrent();

  async function tryNative(command: TextCommand): Promise<ExistingTextCommitOutcome | null> {
    assertCurrent();
    let result: Awaited<ReturnType<typeof commandBus.execute>>;
    try {
      result = await commandBus.execute({ workingBytes: input.pdfBytes, command, signal: input.signal });
    } catch (error) {
      if (isOperationCancelledError(error)) throw error;
      assertCurrent();
      reason = error instanceof Error ? error.message : String(error);
      return null;
    }
    if (result.success) return { strategy: 'native', message: result.message };
    if (result.error?.code === 'STALE_DOCUMENT' || result.error?.code === 'CANCELLED' ||
        result.error?.code === 'NO_WORKING_DOCUMENT' || result.mutated) {
      throw new Error(result.error?.message ?? result.message);
    }
    assertCurrent();
    reason = result.error?.message ?? result.message;
    return null;
  }

  if (assessment?.status === 'native' || assessment?.status === 'reflow-proved') {
    const outcome = await tryNative(materializePdfCommand({
      type: 'REPLACE_EXISTING_TEXT',
      payload: { schemaVersion: 1, span: input.span, intent: assessment.intent, provenance: assessment.provenance },
    }, 'toolbar', input.currentRevisionId));
    if (outcome) return outcome;
  } else if (assessment?.status === 'unavailable') {
    reason = assessment.reasons.join(' ');
  }

  // This source-layout writer is horizontal. Do not rotate an original
  // selection by silently routing non-horizontal edits through it.
  const formSource = (assessment?.status === 'unavailable' && assessment.onlyEditableCorrection)
    || (assessment?.status === 'native' && assessment.provenance.formPath?.length);
  if (!formSource && !input.regionReflow && Math.abs(input.span.rotationDegrees) <= 0.5 && input.span.skewCosine <= 0.01 && input.span.direction !== 'ttb') {
    const paragraph = findParagraphForSpan(input.span, [input.span]);
    const outcome = await tryNative(materializePdfCommand({ type: 'REPLACE_EXISTING_PARAGRAPH', payload: {
      schemaVersion: 1, paragraph, intent: { schemaVersion: 1, paragraphId: paragraph.paragraphId,
        pageIndex: paragraph.pageIndex, originalText: paragraph.fullText, replacementText: input.replacementText,
        styleOverride: input.styleOverride,
        // An ordinary single-row edit is not an implicit request to wrap.
        // The reconstruction writer measures the actual selected font.
        ...(!/[\r\n]/u.test(input.replacementText) ? {layoutMode:'preserve-source-lines' as const}
          : {reflowOptions:{columnWidthPt:Math.max(input.span.advanceWidthPt,input.replacementText.length*input.span.fontSizePt*0.6)}}),
      },
    } }, 'toolbar', input.currentRevisionId));
    if (outcome) return {...outcome,strategy:'reconstructed',message:outcome.message +
      (reason?' Native replacement was unavailable: '+reason:' Source layout reconstruction used instead of direct native replacement.')};
  }
  assertCurrent();
  if (!input.replacementText.trim()) throw new Error(reason ?? 'Could not delete the selected source text; no correction was added.');
  return saveExistingTextCorrection(owner, input.span, input.replacementText, input.styleOverride, reason, input.signal);
}
