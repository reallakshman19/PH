import { planScopedFormRowReplacement } from './scopedFormRowReplacement';
import { planExistingFormTextEdit } from './PdfLibExistingTextForms';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { isAffineNativeTextSpan, isRotatedNativePrefixIntent } from '@/core/existing-text/rotatedTextGeometry';
import {
  createExistingTextEditIntent,
} from '@/core/existing-text/model';
import { isOperationCancelledError, raceWithAbort, throwIfAborted } from '@/core/cancellation/operationCancellation';
import { matchExistingTextSpanToContentStream } from '@/core/existing-text/provenanceMatcher';
import type {
  ExistingTextReconstructedOverlayEvidence,
  ExistingTextNativeFitDiagnostic,
} from '@/core/existing-text/fitTypes';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextProvenanceMatchResult,
  ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import type {
  ExistingTextEditIntent,
  ExistingTextRegionConstraint,
  ExistingTextRegionPreview,
  ExistingTextSpan,
  ExistingTextSpanStyleOverride,
} from '@/core/existing-text/types';
import { FREE_TEXT_FONTS, freeTextFace } from '@/core/annotations/freeTextTypography';
import type { PdfFontMetadata } from '@/core/pdf-fonts';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { prepareExistingTextRegionReflow } from './PdfLibExistingTextRegionReflow';
import { nativeReplacementFont, planExistingTextNativeFontEdit, planExistingTextObjectRewrite, planExistingTextRowRewrite } from './PdfLibExistingTextNativeFontEdit';
import { analyzeExistingTextPageEdit } from './PdfLibExistingTextVisualClearance';
import {
  resolveBestMatchingStandard14Font,
} from './PdfLibExistingTextFont';

export type ExistingTextUiCapability =
  | {
      status: 'reflow-proved';
      intent: ExistingTextEditIntent;
      provenance: ExistingTextSimpleTextOperator;
      preview: ExistingTextRegionPreview;
      nativeFit?: never;
      fontMetadata?: PdfFontMetadata | null;
    }
  | {
      status: 'native';
      intent: ExistingTextEditIntent;
      provenance:
        ExistingTextSimpleTextOperator;
      nativeFit:
        ExistingTextNativeFitDiagnostic
        & { status: 'fits' };
      fontMetadata?: PdfFontMetadata | null;
    }
  | {
      status:
        'fallback-proved';
      intent: ExistingTextEditIntent;
      provenance:
        ExistingTextSimpleTextOperator;
      nativeFit?:
        ExistingTextNativeFitDiagnostic;
      evidence:
        ExistingTextReconstructedOverlayEvidence;
      fontMetadata?: PdfFontMetadata | null;
      fallbackReason?:
        | 'VISUAL_OVERFLOW'
        | 'SUBSET_GLYPH_SUBSTITUTION'
        | 'STYLE_OVERRIDE'
        | 'ROTATED_TEXT';
      substituteFontName?: string;
    }
  | {
      status: 'unavailable';
      reasons: string[];
      onlyEditableCorrection?: boolean;
      intent?: ExistingTextEditIntent;
      provenance?:
        ExistingTextSimpleTextOperator;
      nativeFit?:
        ExistingTextNativeFitDiagnostic;
      fontMetadata?: PdfFontMetadata | null;
    };

export interface ExistingTextUiEvaluationInput {
  pdfBytes: Uint8Array;
  currentRevisionId: string;
  span: ExistingTextSpan;
  replacementText: string;
  styleOverride?: ExistingTextSpanStyleOverride;
  regionReflow?: ExistingTextRegionConstraint;
  signal?: AbortSignal;
}

interface PreparedDocument {
  document: import('pdf-lib').PDFDocument;
  lib: Awaited<ReturnType<typeof pdfLib>>;
  page?: {
    content: ExistingTextContentStreamReadResult;
    lastMatch?: { spanKey: string; result: ExistingTextProvenanceMatchResult };
  };
}

// The UI reuses the decoded page and the last source match on that page.
// Commands verify the source in their own mutation session before writing.
const preparedDocuments = new WeakMap<Uint8Array, {
  revisionId: string;
  prepared: Promise<PreparedDocument>;
}>();

async function openDocument(bytes: Uint8Array): Promise<PreparedDocument> {
  const lib = await pdfLib();
  const document = await lib.PDFDocument.load(bytes, {
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
  return { document, lib };
}

async function prepareDocument(input: ExistingTextUiEvaluationInput): Promise<PreparedDocument> {
  let current = preparedDocuments.get(input.pdfBytes);
  if (current?.revisionId !== input.currentRevisionId) {
    current = { revisionId: input.currentRevisionId, prepared: openDocument(input.pdfBytes) };
    preparedDocuments.set(input.pdfBytes, current);
    const cached = current;
    void current.prepared.catch(() => {
      if (preparedDocuments.get(input.pdfBytes) === cached) preparedDocuments.delete(input.pdfBytes);
    });
  }
  return raceWithAbort(current.prepared, input.signal, 'load PDF for existing-text analysis');
}

export async function evaluateExistingTextUiCapability(
  input: ExistingTextUiEvaluationInput,
): Promise<ExistingTextUiCapability> {
  if (
    input.span.editability
      === 'unsupported'
  ) {
    return {
      status: 'unavailable',
      reasons: [
        'This text span is unsupported for existing-PDF editing.',
      ],
    };
  }

  let intent:
    ExistingTextEditIntent;
  try {
    intent =
      createExistingTextEditIntent(
        input.span,
        input.replacementText,
        input.styleOverride,
      );
  } catch (error) {
    return {
      status: 'unavailable',
      reasons: [
        error instanceof Error
          ? error.message
          : String(error),
      ],
    };
  }

  throwIfAborted(input.signal, 'analyze existing-text edit');
  const prepared = await prepareDocument(input);
  const { document, lib } = prepared;
  if (prepared.page?.content.pageIndex !== input.span.pageIndex) {
    prepared.page = { content: readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal) };
  }
  if (input.span.nativeSource?.formPath && input.span.revisionId !== input.currentRevisionId) return {
    status: 'unavailable', intent, onlyEditableCorrection: true,
    reasons: ['The selected PDF Form occurrence belongs to an earlier revision.'],
  };
  if (input.span.nativeRow && input.span.nativeSource?.formPath) {
    try {
      if (input.regionReflow) throw Error('Use frame resize for scoped row reflow.');
      const row = planScopedFormRowReplacement(document,lib,prepared.page.content,input.span,intent,input.currentRevisionId,input.signal);
      return {status:'native',intent:{...intent,nativeFontEdit:true,rowRewrite:row.first.range},
        provenance:row.first.plan.provenance,nativeFit:row.fit,fontMetadata:row.first.plan.metadata};
    } catch (error) {
      if(isOperationCancelledError(error)) throw error;
      return {status:'unavailable',intent,onlyEditableCorrection:true,reasons:[error instanceof Error?error.message:String(error)]};
    }
  }
  const form = planExistingFormTextEdit(document, lib, prepared.page.content, input.span, intent, input.signal);
  if (form.kind === 'editable' && input.regionReflow) return {
    status: 'unavailable', intent, onlyEditableCorrection: true,
    reasons: ['Native region reflow cannot change the contents of this shared PDF object.'],
  };
  if (form.kind === 'editable') return {
    status: 'native', intent: { ...intent, nativeFontEdit: true },
    provenance: form.plan.provenance, nativeFit: form.plan.fit, fontMetadata: form.plan.metadata,
  };
  if (form.kind === 'unsafe') return { status: 'unavailable', intent, reasons: [form.reason], onlyEditableCorrection: true };

  if (input.regionReflow) {
    try {
      if (input.span.revisionId !== input.currentRevisionId || input.styleOverride) {
        throw new Error('The selected text or style does not match this reflow request.');
      }
      const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
      const plan = await prepareExistingTextRegionReflow(document, lib, content, input.span, input.replacementText,
        input.regionReflow, input.signal);
      return { status: 'reflow-proved', preview: plan.preview, provenance: plan.first.show.provenance,
        intent: { ...intent, regionReflow: input.regionReflow,
          ...(plan.first.range.end - plan.first.range.start < input.span.text.length ? { sourceFragment: plan.first.range } : {}) } };
    } catch (error) {
      if (isOperationCancelledError(error)) throw error;
      return { status: 'unavailable', reasons: [error instanceof Error ? error.message : 'Could not check the reflow region.'] };
    }
  }
  if (isAffineNativeTextSpan(input.span) && !isRotatedNativePrefixIntent(input.span, intent)) {
    const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
    const source = matchExistingTextSpanToContentStream({ span: input.span, content });
    if (source.status === 'matched') {
      const page = document.getPage(input.span.pageIndex);
      const fontMetadata = extractPdfFontFromPage(page, source.provenance.fontResourceName, lib);
      if (fontMetadata) {
        const edit = await planExistingTextObjectRewrite(content, input.span, source.provenance, intent, fontMetadata, page, lib);
        if (edit) return { status: 'native', intent: { ...intent, nativeFontEdit: true },
          provenance: source.provenance, nativeFit: edit.fit, fontMetadata };
      }
    }
  }

  // A physically selected Unicode edit must use the source-object writer,
  // not the legacy ASCII operand-fit route. Recover from the actual selected
  // resource before the secondary page-wide clearance/legacy fit analysis.
  // The source-object planner still verifies the original show and visibility.
  if (input.span.editability === 'native-replacement-candidate' &&
      input.span.nativeSource && input.span.revisionId === input.currentRevisionId &&
      prepared.page.content.complete && /[^\x20-\x7e]/u.test(input.replacementText) &&
      !/\p{Cc}/u.test(input.replacementText)) {
    const match = matchExistingTextSpanToContentStream({span:input.span,content:prepared.page.content});
    if (match.status === 'matched') {
      try {
        const page=document.getPage(input.span.pageIndex);
        const metadata=extractPdfFontFromPage(page,match.provenance.fontResourceName,lib);
        const edit=metadata && await planExistingTextObjectRewrite(prepared.page.content,input.span,
          match.provenance,intent,metadata,page,lib);
        throwIfAborted(input.signal,'recover native Unicode edit');
        if(edit) return {status:'native',intent:{...intent,nativeFontEdit:true},
          provenance:match.provenance,nativeFit:edit.fit,fontMetadata:metadata};
      } catch(error) {
        if(isOperationCancelledError(error))throw error;
        // Continue with the existing detailed analysis and correction paths.
      }
    }
  }

  const { clearance, provenance, sourceFragment, sourceFragments } = await analyzeExistingTextPageEdit(
    document,
    lib,
    { currentRevisionId: input.currentRevisionId, span: input.span, intent, signal: input.signal },
    () => {
      if (prepared.page?.content.pageIndex !== input.span.pageIndex) {
        prepared.page = {
          content: readExistingTextPageContentStreamsFromDocument(
            document, input.span.pageIndex, lib, input.signal,
          ),
        };
      }
      const { page } = prepared;
      // Worker messages clone the span object. Compare its full source
      // identity and geometry so the cache also works across those messages.
      const spanKey = JSON.stringify(input.span);
      if (page.lastMatch?.spanKey !== spanKey) {
        page.lastMatch = {
          spanKey,
          result: matchExistingTextSpanToContentStream({ span: input.span, content: page.content }),
        };
      }
      return { content: page.content, match: page.lastMatch.result };
    },
  );
  if (sourceFragment) intent = { ...intent, sourceFragment };
  if (sourceFragments) intent = { ...intent, sourceFragments };
  if (!provenance) {
    if (prepared.page && input.span.editability === 'native-replacement-candidate') {
      const row = await planExistingTextRowRewrite(prepared.page.content, input.span, intent, document.getPage(input.span.pageIndex), lib);
      if (row) return { status: 'native', intent: { ...intent, sourceFragment: undefined, sourceFragments: undefined, rowRewrite: row.first.range },
        provenance: row.first.show.provenance, nativeFit: row.fit };
    }
    return {
      status: 'unavailable',
      intent,
      reasons: clearance.status === 'unproved' ? clearance.diagnostics : [],
    };
  }

  const isRotated = Math.abs(input.span.rotationDegrees ?? 0) > 0.5;

  if (!sourceFragment && !sourceFragments && prepared.page && clearance.fontMetadata
    && (nativeReplacementFont(input.styleOverride) || (!input.styleOverride && clearance.nativeFit?.status === 'overflows'))) {
    const direct = planExistingTextNativeFontEdit(prepared.page.content, input.span, provenance, intent,
      clearance.fontMetadata, document.getPage(input.span.pageIndex), lib);
    if (direct) return {
      status: 'native', intent: { ...intent, nativeFontEdit: true }, provenance,
      nativeFit: direct.fit, fontMetadata: clearance.fontMetadata,
    };
  }

  if (
    !input.styleOverride &&
    /^[\x20-\x7e]*$/.test(input.replacementText) &&
    (!isRotated || (clearance.fontMetadata?.subtype === 'TrueType' &&
      isRotatedNativePrefixIntent(input.span, intent))) &&
    clearance.nativeFit
    && clearance.nativeFit.status
      === 'fits'
  ) {
    return {
      status: 'native',
      intent,
      provenance,
      nativeFit:
        clearance.nativeFit,
      fontMetadata: clearance.fontMetadata,
    };
  }

  // A failed clearance assessment is not an editing prohibition.
  if (!sourceFragment && !sourceFragments && prepared.page && clearance.fontMetadata &&
      input.span.editability === 'native-replacement-candidate') {
    const rewrite = await planExistingTextObjectRewrite(prepared.page.content, input.span, provenance, intent,
      clearance.fontMetadata, document.getPage(input.span.pageIndex), lib);
    if (rewrite) return {
      status: 'native', intent: { ...intent, nativeFontEdit: true }, provenance,
      nativeFit: rewrite.fit, fontMetadata: clearance.fontMetadata,
    };
  }

  if (prepared.page && input.span.editability === 'native-replacement-candidate') {
    const row = await planExistingTextRowRewrite(prepared.page.content, input.span, intent, document.getPage(input.span.pageIndex), lib);
    if (row) return { status: 'native', intent: { ...intent, sourceFragment: undefined, sourceFragments: undefined, rowRewrite: row.first.range },
      provenance: row.first.show.provenance, nativeFit: row.fit };
  }

  if (
    clearance.status
      === 'proved'
  ) {
    const family = input.styleOverride?.fontFamily;
    const isSubsetSubstitution = !family &&
      clearance.nativeFit?.status === 'unmeasurable' &&
      clearance.nativeFit.reason === 'MISSING_SUBSET_GLYPHS';
    const isStyleOverridden = Boolean(input.styleOverride);

    const substituteFontName = family ? FREE_TEXT_FONTS[freeTextFace(family)].label : resolveBestMatchingStandard14Font(
      clearance.fontMetadata,
      provenance.fontResourceName,
    );

    return {
      status: 'fallback-proved',
      intent,
      provenance,
      nativeFit: clearance.nativeFit,
      evidence: clearance.evidence,
      fontMetadata: clearance.fontMetadata,
      fallbackReason: isSubsetSubstitution
        ? 'SUBSET_GLYPH_SUBSTITUTION'
        : isStyleOverridden
        ? 'STYLE_OVERRIDE'
        : isRotated
        ? 'ROTATED_TEXT'
        : 'VISUAL_OVERFLOW',
      substituteFontName,
    };
  }

  const reasons = [...clearance.reasons, ...clearance.diagnostics];
  if (
    clearance.nativeFit?.status === 'unmeasurable' &&
    clearance.nativeFit.reason === 'MISSING_SUBSET_GLYPHS'
  ) {
    const missing = clearance.nativeFit.missingCharacters ?? [];
    reasons.unshift(
      missing.length > 0
        ? `The font subset does not contain characters: ${missing.join(', ')}.`
        : 'The font subset does not contain the required glyphs.',
    );
  }

  return {
    status: 'unavailable',
    intent,
    provenance,
    ...(clearance.nativeFit
      ? {
          nativeFit:
            clearance.nativeFit,
        }
      : {}),
    fontMetadata: clearance.fontMetadata,
    reasons,
  };
}
