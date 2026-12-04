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

/** Place a correction adjacent to the source rather than masking unknown paint. */
export function correctionRect(span: ExistingTextSpan, text: string, page: {width: number; height: number}, fontSize = span.fontSizePt) {
  const size = Math.max(6, Number.isFinite(fontSize) ? fontSize : 12);
  const width = Math.min(page.width, Math.max(80, span.advanceWidthPt, Math.min(280, text.length * size * 0.55 + 12)));
  const lineCount = text.split(/\r\n?|\n/u).reduce((sum, line) =>
    sum + Math.max(1, Math.ceil(line.length * size * 0.55 / Math.max(1, width - 12))), 0);
  const height = Math.min(page.height, Math.max(28, lineCount * size * 1.35 + 12));
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, Math.max(0, max)));
  const below = span.originPt.y - height - Math.max(6, size * 0.4);
  const above = span.originPt.y + Math.max(size, span.sourceHeightPt) + 6;
  return { x: clamp(span.originPt.x, page.width-width), y: clamp(below >= 0 ? below : above, page.height-height), width, height };
}

/** Reuse Writer's durable command/history/export model. The original PDF
 * remains intact and the correction remains separately editable. */
export async function saveExistingTextCorrection(
  owner: DocumentMutationOwner, span: ExistingTextSpan, replacementText: string,
  style?: ExistingTextSpanStyleOverride, reason?: string,
): Promise<ExistingTextCommitOutcome> {
  assertDocumentMutationOwner(owner);
  const page = owner.session.pageGraph?.pages[span.pageIndex];
  if (!page || page.pageId !== span.pageId || owner.session.documentKey !== span.revisionId ||
      !replacementText.trim() || ![span.originPt.x, span.originPt.y, page.width, page.height].every(Number.isFinite)) {
    throw new Error('The correction draft is retained in the editor; the selected page is no longer available.');
  }
  const [{ useWriterV2Store }, { createTextCalloutElement }] = await Promise.all([
    import('@/core/writer-v2/writerV2Store'), import('@/core/writer-v2/writerElementFactory'),
  ]);
  assertDocumentMutationOwner(owner);
  const result = await useWriterV2Store.getState().dispatchWriterCommandDurableLatest(state => {
    assertDocumentMutationOwner(owner);
    const element = createTextCalloutElement({
      documentFingerprint: state.currentDocumentFingerprint ?? span.revisionId,
      pageIndex: span.pageIndex, anchorPoint: span.originPt,
      rect: correctionRect(span, replacementText, page, style?.fontSizePt), text: replacementText,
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
      (reason ? ' ' + reason : '') };
}

/** One Apply route, not a separate qualification step. */
export async function commitExistingTextDraft(
  input: ExistingTextUiEvaluationInput, capability?: ExistingTextUiCapability | null,
  owner = captureDocumentMutationOwner(),
): Promise<ExistingTextCommitOutcome> {
  throwIfAborted(input.signal, 'apply existing PDF text');
  let assessment = capability;
  let reason: string | undefined;
  try { assessment ??= await checkExistingTextCapability(input); }
  catch (error) {
    if (input.signal?.aborted || isOperationCancelledError(error)) throw error;
    reason = error instanceof Error ? error.message : String(error);
  }
  throwIfAborted(input.signal, 'apply existing PDF text');
  if (assessment && assessment.status !== 'unavailable' && assessment.status !== 'fallback-proved') {
    const native = assessment.status === 'native' || assessment.status === 'reflow-proved';
    try {
      const result = await commandBus.execute({
        workingBytes: input.pdfBytes,
        command: materializePdfCommand({
          type: native ? 'REPLACE_EXISTING_TEXT' : 'RECONSTRUCT_EXISTING_TEXT',
          payload: { schemaVersion: 1, span: input.span, intent: assessment.intent, provenance: assessment.provenance },
        }, 'toolbar', input.currentRevisionId),
      });
      if (result.success) return { strategy: native ? 'native' : 'reconstructed',
        message: result.message + (native ? '' : ' Visual reconstruction may retain original searchable text.') };
      if (result.error?.code === 'STALE_DOCUMENT' || result.error?.code === 'CANCELLED' ||
          result.error?.code === 'NO_WORKING_DOCUMENT' || result.mutated) {
        throw Object.assign(new Error(result.error?.message ?? result.message), { noRecovery: true });
      }
      reason = result.error?.message ?? result.message;
    } catch (error) {
      if (input.signal?.aborted || isOperationCancelledError(error) ||
          (typeof error === 'object' && error !== null && 'noRecovery' in error)) throw error;
      assertDocumentMutationOwner(owner);
      reason = error instanceof Error ? error.message : String(error);
    }
  } else if (assessment?.status === 'unavailable') { reason = assessment.reasons.join(' '); }
  // For non-ASCII text or styling, use the same source-excising layout
  // writer before any visual-only recovery. Keep rotated text on its original
  // native path; this horizontal layout must not silently rotate it.
  if (!input.regionReflow && Math.abs(input.span.rotationDegrees) <= 0.5 && input.span.direction !== 'ttb') {
    assertDocumentMutationOwner(owner);
    const paragraph = findParagraphForSpan(input.span, [input.span]);
    const result = await commandBus.execute({
      workingBytes: input.pdfBytes,
      command: materializePdfCommand({ type: 'REPLACE_EXISTING_PARAGRAPH', payload: {
        schemaVersion: 1, paragraph, intent: { schemaVersion: 1, paragraphId: paragraph.paragraphId,
          pageIndex: paragraph.pageIndex, originalText: paragraph.fullText, replacementText: input.replacementText,
          styleOverride: input.styleOverride,
          reflowOptions: { columnWidthPt: Math.max(input.span.advanceWidthPt, input.replacementText.length * input.span.fontSizePt * 0.6) },
        },
      } }, 'toolbar', input.currentRevisionId),
    });
    if (result.success) return { strategy: 'native', message: result.message };
    if (result.error?.code === 'STALE_DOCUMENT' || result.error?.code === 'CANCELLED' ||
        result.error?.code === 'NO_WORKING_DOCUMENT' || result.mutated) throw new Error(result.error?.message ?? result.message);
    reason = result.error?.message ?? result.message;
  }
  throwIfAborted(input.signal, 'retain PDF text correction');
  return saveExistingTextCorrection(owner, input.span, input.replacementText, input.styleOverride, reason);
}
