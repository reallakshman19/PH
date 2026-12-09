import { verifiedNativeFontMetadata } from './nativeFontInventory';
import { isRotatedNativePrefixIntent } from '@/core/existing-text/rotatedTextGeometry';
import { computeLineAlignmentLayout } from '@/core/existing-text/alignmentEngine';
import { measureEditorFontInk } from '@/core/pdf-fonts/editorPdfFont';
import {
  isOperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import {
  createExistingTextEditIntent,
  validateExistingTextEditIntentAgainstSpan,
} from '@/core/existing-text/model';
import { projectNativeTextFragmentEdit } from '@/core/existing-text/independentTextShow';
import {
  matchExistingTextSpanToContentStream,
} from '@/core/existing-text/provenanceMatcher';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextProvenanceMatchResult,
  ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import type {
  ExistingTextEditIntent,
  ExistingTextFragmentRange,
  ExistingTextSpan,
} from '@/core/existing-text/types';
import type {
  ExistingTextFitRect,
  ExistingTextNativeFitDiagnostic,
} from '@/core/existing-text/fitTypes';
import type {
  ExistingTextVisualClearanceAnalysisResult,
  ExistingTextVisualClearanceUnprovedReason,
} from '@/core/existing-text/visualClearanceTypes';
import {
  scanExistingTextVisualClearancePaint,
} from '@/core/existing-text/visualClearanceScanner';
import {
  ExistingTextReplacementError,
} from '@/core/existing-text/replacementError';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  readExistingTextPageContentStreamsFromDocument,
} from './PdfLibExistingTextContentStreams';
import {
  measureExistingTextNativeFit,
} from './PdfLibExistingTextFit';
import {
  embedExistingTextReconstructionFont,
  resolveExistingTextStandard14BaseFont,
  resolveBestMatchingStandard14Font,
} from './PdfLibExistingTextFont';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { planTrueTypeTextReplacement } from './PdfLibExistingTextTrueType';
import { planAtomicNativeTextFragments } from './PdfLibExistingTextReplacement';
import { planExistingTextDigitFallback } from './PdfLibExistingTextDigitFallback';
import type { PdfFontMetadata } from '@/core/pdf-fonts';

type PdfLibDocument =
  import('pdf-lib').PDFDocument;
type PdfLibNamespace =
  Awaited<ReturnType<typeof pdfLib>>;

interface ExistingTextPageEditInput {
  currentRevisionId: string;
  span: ExistingTextSpan;
  intent: ExistingTextEditIntent;
  signal?: AbortSignal;
}

interface ExistingTextVisualClearanceInput extends ExistingTextPageEditInput {
  provenance: ExistingTextSimpleTextOperator;
}

interface ExistingTextPageEditAnalysis {
  clearance: ExistingTextVisualClearanceAnalysisResult;
  provenance?: ExistingTextSimpleTextOperator;
  sourceFragment?: ExistingTextFragmentRange;
  sourceFragments?: readonly ExistingTextFragmentRange[];
}

interface ExistingTextPageEditSource {
  content: ExistingTextContentStreamReadResult;
  match: ExistingTextProvenanceMatchResult;
}

export async function analyzeExistingTextVisualClearance(
  input: ExistingTextVisualClearanceInput & {
    pdfBytes: Uint8Array;
  },
): Promise<ExistingTextVisualClearanceAnalysisResult> {
  try {
    throwIfAborted(
      input.signal,
      'load PDF for existing-text visual clearance',
    );
    const lib = await pdfLib();
    const document =
      await raceWithAbort(
        lib.PDFDocument.load(
          input.pdfBytes,
          {
            throwOnInvalidObject:
              false,
            updateMetadata: false,
          },
        ),
        input.signal,
        'load PDF for existing-text visual clearance',
      );

    return await analyzeExistingTextVisualClearanceInDocument(
      document,
      lib,
      input,
    );
  } catch (error) {
    if (
      isOperationCancelledError(error)
    ) {
      throw error;
    }
    return unproved(
      'PDF_ANALYSIS_FAILED',
      [
        error instanceof Error
          ? error.message
          : String(error),
      ],
    );
  }
}

export async function analyzeExistingTextVisualClearanceInDocument(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextVisualClearanceInput,
): Promise<ExistingTextVisualClearanceAnalysisResult> {
  const analysis = await analyzeExistingTextPageEdit(document, lib, input);
  return analysis.clearance;
}

export async function analyzeExistingTextPageEdit(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextPageEditInput & { provenance?: ExistingTextSimpleTextOperator },
  readSource = (): ExistingTextPageEditSource => {
    const content = readExistingTextPageContentStreamsFromDocument(
      document, input.span.pageIndex, lib, input.signal,
    );
    return { content, match: matchExistingTextSpanToContentStream({ span: input.span, content }) };
  },
): Promise<ExistingTextPageEditAnalysis> {
  if (
    input.span.editability
    !== 'native-replacement-candidate'
    && !input.span.reasons.includes('ROTATED_TEXT')
  ) {
    return {
      clearance: unproved('SPAN_NOT_NATIVE_REPLACEMENT_CANDIDATE', [
        'This analysis requires a native text candidate with exact operator provenance.',
      ]),
    };
  }

  const intentValidation =
    validateExistingTextEditIntentAgainstSpan(
      input.intent,
      input.span,
    );
  if (
    input.currentRevisionId
      !== input.span.revisionId
    || input.intent.sourceRevisionId
      !== input.currentRevisionId
    || !intentValidation.ok
  ) {
    return {
      clearance: unproved('STALE_EDIT_INTENT', [
        ...intentValidation.errors,
        ...(input.currentRevisionId !== input.span.revisionId
          ? ['The document revision has changed since the text was inspected.']
          : []),
      ]),
    };
  }

  try {
    throwIfAborted(
      input.signal,
      'analyze existing-text visual clearance',
    );

    const { content, match: currentMatch } = readSource();
    if (!content.complete) {
      return {
        clearance: unproved(
          'INCOMPLETE_CONTENT_STREAM_SET',
          content.diagnostics.map((diagnostic) => diagnostic.message),
        ),
      };
    }
    if (currentMatch.status === 'unmapped' &&
        currentMatch.reason === 'NO_SIMPLE_TEXT_OPERATOR_MATCH' &&
        !input.provenance && !input.intent.styleOverride) {
      const fragment = projectNativeTextFragmentEdit(content, input.span, input.intent.replacementText);
      if ('reason' in fragment) {
        try {
          const plan = await planAtomicNativeTextFragments(document, lib, content, input.span, input.intent,
            input.currentRevisionId, input.signal);
          return { clearance: unproved('NATIVE_OVERFLOW_FIT_REQUIRED', [], plan.fit),
            provenance: plan.provenance, sourceFragments: plan.ranges };
        } catch (error) {
          if (isOperationCancelledError(error)) throw error;
          return { clearance: unproved('TARGET_PROVENANCE_MISMATCH', [
            error instanceof Error ? error.message : fragment.reason,
          ]) };
        }
      }
      const { span, show, range, replacementText } = fragment;
      const provenance = show.provenance;
      const clearance = await analyzeMatchedText(document, lib, {
        ...input, span, provenance, intent: createExistingTextEditIntent(span, replacementText),
      }, content, true);
      return { clearance, provenance, sourceFragment: range };
    }
    if (
      currentMatch.status
        !== 'matched'
      || (input.provenance && !sameProvenance(
        currentMatch.provenance,
        input.provenance,
      ))
    ) {
      const diagnostics = currentMatch.status === 'unmapped'
        ? [
            `Exact current text provenance is unavailable: ${currentMatch.reason}.`,
            ...currentMatch.diagnostics,
          ]
        : ['Current page provenance no longer matches the supplied target operator.'];
      return { clearance: unproved('TARGET_PROVENANCE_MISMATCH', diagnostics) };
    }

    const provenance = currentMatch.provenance;
    const clearance = await analyzeMatchedText(
      document, lib, { ...input, provenance }, content,
    );
    return { clearance, provenance };
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    return { clearance: analysisFailed(error) };
  }
}

async function analyzeMatchedText(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextVisualClearanceInput,
  content: ExistingTextContentStreamReadResult,
  nativeOnly = false,
): Promise<ExistingTextVisualClearanceAnalysisResult> {
    const page =
      document.getPage(
        input.span.pageIndex,
      );
    let baseFont: string;
    let fontMetadata: PdfFontMetadata | null = null;
    try {
      fontMetadata = extractPdfFontFromPage(
        page,
        input.provenance.fontResourceName,
        lib,
      );
      if (fontMetadata) {
        fontMetadata = await verifiedNativeFontMetadata(page, fontMetadata, content.fontDecoders?.[input.provenance.fontResourceName], lib);
        baseFont = fontMetadata.baseFont;
      } else {
        baseFont =
          resolveExistingTextStandard14BaseFont(
            page,
            input.provenance
              .fontResourceName,
            lib,
          );
      }
    } catch (error) {
      if (
        error
        instanceof ExistingTextReplacementError
      ) {
        return unproved(
          'FONT_RESOURCE_UNSUPPORTED',
          [
            error.message,
            ...(error.details ?? []),
          ],
        );
      }
      throw error;
    }

    const isStyleOverridden = Boolean(input.intent.styleOverride);
    const isRotated = Math.abs(input.span.rotationDegrees ?? 0) > 0.5;
    const rotatedPrefix = isRotated && isRotatedNativePrefixIntent(input.span, input.intent);
    const trueTypePlan = fontMetadata?.subtype === 'TrueType' && !isStyleOverridden && (!isRotated || rotatedPrefix)
      ? planTrueTypeTextReplacement(content, input.span, input.provenance, input.intent.replacementText, fontMetadata, page, lib)
      : null;
    if (rotatedPrefix && trueTypePlan?.status === 'ready') {
      // The native operand was proved. Do not route this through the rotated
      // reconstruction path, whose whiteout would replace nearby paint.
      return unproved('NATIVE_OVERFLOW_FIT_REQUIRED', [], trueTypePlan.fit, fontMetadata);
    }
    if (trueTypePlan?.status === 'unavailable' && !trueTypePlan.fit) {
      return unproved('FONT_RESOURCE_UNSUPPORTED', [trueTypePlan.reason], undefined, fontMetadata);
    }
    if (trueTypePlan?.status === 'unavailable' && trueTypePlan.blockedByGeometry) {
      return unproved('NATIVE_TEXT_CLEARANCE_BLOCKED', [trueTypePlan.reason], trueTypePlan.fit, fontMetadata);
    }
    const nativeFit = trueTypePlan?.fit ??
      await measureExistingTextNativeFit(
        {
          baseFont,
          fontMetadata,
          sourceText:
            input.intent.expectedText,
          replacementText:
            input.intent.replacementText,
          observedAdvancePt:
            input.span.advanceWidthPt,
          fontSizePt:
            input.provenance
              .fontSizePt,
          spacingPt:
            input.provenance
              .spacingPt,
          signal: input.signal,
        },
        lib,
      );

    if (
      nativeFit.sourceText
        !== input.intent.expectedText
      || nativeFit.replacementText
        !== input.intent.replacementText
      || nativeFit.observedAdvancePt
        !== input.span.advanceWidthPt
      || nativeFit.fontSizePt
        !== input.provenance
          .fontSizePt
    ) {
      return unproved(
        'FIT_IDENTITY_MISMATCH',
        [
          'Recomputed fit diagnostic does not match the active span/intent/provenance identity.',
        ],
        nativeFit,
        fontMetadata,
      );
    }

    if (trueTypePlan?.status === 'unavailable' && nativeFit.status === 'unmeasurable' && !isStyleOverridden && !isRotated) {
      const matchedDigit = await planExistingTextDigitFallback(document, page, lib, content, input.span, input.provenance, nativeFit, input.signal);
      if (matchedDigit) return unproved('NATIVE_OVERFLOW_FIT_REQUIRED', [], matchedDigit.fit, fontMetadata);
    }

    if (nativeOnly) {
      return unproved('NATIVE_OVERFLOW_FIT_REQUIRED', [
        ...(nativeFit.status === 'fits' ? [] : [
          trueTypePlan?.status === 'unavailable' ? trueTypePlan.reason
            : 'The changed fragment could not be replaced within its verified bounds.',
        ]),
      ], nativeFit, fontMetadata);
    }

    const isSubsetMissingGlyphs =
      nativeFit.status === 'unmeasurable' &&
      nativeFit.reason === 'MISSING_SUBSET_GLYPHS';

    const isErasure = input.intent.replacementText === '';

    if (
      nativeFit.status !== 'overflows' &&
      !isSubsetMissingGlyphs &&
      !isStyleOverridden &&
      !isRotated &&
      !isErasure
    ) {
      return unproved(
        'NATIVE_OVERFLOW_FIT_REQUIRED',
        [
          `Visual fallback evidence is only produced for measurable native overflow, subset/style fallback, or rotated text; fit status is ${nativeFit.status}.`,
        ],
        nativeFit,
        fontMetadata,
      );
    }

    const style = input.intent.styleOverride;
    const targetSizePt = style?.fontSizePt ?? input.provenance.fontSizePt;

    // The reconstructed writer draws the resolved font at its
    // natural metric width. PDF.js observed advance can differ slightly from
    // pdf-lib metrics even though the admitted source subset rejects Tz/Tc/Tw.
    // Prove clearance for the larger width so the actual redraw can never
    // extend beyond the independently cleared envelope.
    let reconstructedAdvancePt: number;
    let replacementInk: ExistingTextFitRect | undefined;
    if (isErasure) {
      reconstructedAdvancePt = input.span.advanceWidthPt;
    } else if (nativeFit.status === 'overflows' && !isStyleOverridden && fontMetadata?.subtype !== 'TrueType') {
      reconstructedAdvancePt = Math.max(
        nativeFit.projectedReplacementAdvancePt,
        nativeFit.measuredReplacementWidthPt,
      );
    } else {
      try {
        const substituteFontName = resolveBestMatchingStandard14Font(fontMetadata, baseFont);
        const measurementDoc = await lib.PDFDocument.create();
        const { font, outline } = await raceWithAbort(
          embedExistingTextReconstructionFont(measurementDoc, lib, substituteFontName, style, input.intent.replacementText),
          input.signal,
          'load reconstructed existing-text font metrics',
        );
        const measuredWidth = font.widthOfTextAtSize(
          input.intent.replacementText,
          targetSizePt,
        );
        reconstructedAdvancePt = Math.max(
          input.span.advanceWidthPt,
          measuredWidth,
          trueTypePlan?.fit?.status === 'overflows' ? trueTypePlan.fit.projectedReplacementAdvancePt : 0,
        );
        if (outline) {
          if (isRotated) {
            return unproved('CLEARANCE_GEOMETRY_INVALID', [
              'Bundled replacement fonts are available for horizontal PDF text.',
            ], nativeFit, fontMetadata);
          }
          const layout = computeLineAlignmentLayout(input.intent.replacementText, measuredWidth, reconstructedAdvancePt,
            style?.align, true, { horizontalScalePercent: style?.horizontalScalePercent, letterSpacingPt: style?.letterSpacingPt });
          const ink = measureEditorFontInk(outline, input.intent.replacementText,
            targetSizePt, layout.charSpacingPt, layout.horizontalScalePercent / 100);
          if (ink) {
            replacementInk = {
              x: input.span.originPt.x + layout.offsetX + ink.minX,
              y: input.span.originPt.y + ink.minY,
              width: ink.maxX - ink.minX,
              height: ink.maxY - ink.minY,
            };
          }
        }
      } catch (error) {
        if (isOperationCancelledError(error)) throw error;
        // A visual reconstruction font may not encode the replacement.
        // Keep the already resolved native source and fit diagnostics so
        // the caller can try actual embedded-glyph and Unicode recovery.
        return unproved('PDF_ANALYSIS_FAILED', [
          error instanceof Error ? error.message : String(error),
        ], nativeFit, fontMetadata);
      }
    }

    const geometry =
      buildClearanceGeometry(
        input.span,
        reconstructedAdvancePt,
        targetSizePt,
      );
    if (!geometry) {
      return unproved(
        'CLEARANCE_GEOMETRY_INVALID',
        [
          'Unable to derive finite positive source/replacement clearance geometry.',
        ],
        nativeFit,
        fontMetadata,
      );
    }

    if (replacementInk) {
      const box = geometry.clearanceRectPt;
      const x = Math.min(box.x, replacementInk.x);
      const y = Math.min(box.y, replacementInk.y);
      geometry.clearanceRectPt = {
        x, y,
        width: Math.max(box.x + box.width, replacementInk.x + replacementInk.width) - x,
        height: Math.max(box.y + box.height, replacementInk.y + replacementInk.height) - y,
      };
    }

    const scan =
      scanExistingTextVisualClearancePaint({
        streams: content.streams,
        provenance:
          input.provenance,
        clearanceRectPt:
          geometry.clearanceRectPt,
      });
    if (scan.status !== 'proved') {
      return {
        status: 'unproved',
        reasons: scan.reasons,
        diagnostics: trueTypePlan?.status === 'unavailable'
          ? [...scan.diagnostics, trueTypePlan.reason]
          : scan.diagnostics,
        nativeFit,
        fontMetadata,
      };
    }

    return {
      status: 'proved',
      nativeFit,
      evidence: {
        schemaVersion: 1,
        sourceRevisionId:
          input.span.revisionId,
        pageId:
          input.span.pageId,
        spanId:
          input.span.id,
        sourceCoverage:
          'proved',
        clearanceRectPt:
          geometry.clearanceRectPt,
        background: {
          kind: 'solid',
          colorHex:
            scan.backgroundColorHex,
        },
        foreignPaintIntersections: 0,
        replacementBoundsPt:
          geometry
            .replacementBoundsPt,
      },
      proof: {
        schemaVersion: 1,
        proofMode: content.streams.length === 1
          ? 'single-stream-solid-background-target-text-only'
          : 'ordered-streams-solid-background-target-text-only',
        streamIndex: input.provenance.streamIndex,
        streamRef: input.provenance.streamRef,
        targetOperatorIndex:
          scan.targetOperatorIndex,
        operatorCount:
          scan.operatorCount,
        backgroundPaintOperatorIndex:
          scan.backgroundPaintOperatorIndex,
        backgroundRectPt:
          scan.backgroundRectPt,
        backgroundColorHex:
          scan.backgroundColorHex,
        targetTextColorHex:
          scan.targetTextColorHex,
        sourceBoundsPt:
          geometry.sourceBoundsPt,
        replacementBoundsPt:
          geometry
            .replacementBoundsPt,
        clearanceRectPt:
          geometry.clearanceRectPt,
        foreignPaintIntersections: 0,
      },
      fontMetadata,
    };
}

function analysisFailed(error: unknown): ExistingTextVisualClearanceAnalysisResult {
  return unproved('PDF_ANALYSIS_FAILED', [
    error instanceof Error ? error.message : String(error),
  ]);
}

function buildClearanceGeometry(
  span: ExistingTextSpan,
  projectedReplacementAdvancePt:
    number,
  fontSizePt: number,
): {
  sourceBoundsPt:
    ExistingTextFitRect;
  replacementBoundsPt:
    ExistingTextFitRect;
  clearanceRectPt:
    ExistingTextFitRect;
} | null {
  const ascentPt =
    Math.max(
      span.sourceHeightPt,
      fontSizePt,
    );
  const descentPt =
    fontSizePt * 0.25;
  const y =
    span.originPt.y
    - descentPt;
  const height =
    ascentPt + descentPt;
  const sourceWidth =
    span.advanceWidthPt;
  const replacementWidth =
    projectedReplacementAdvancePt;

  if (
    [
      span.originPt.x,
      y,
      height,
      sourceWidth,
      replacementWidth,
    ].some(
      (value) =>
        !Number.isFinite(value),
    )
    || height <= 0
    || sourceWidth <= 0
    || replacementWidth <= 0
  ) {
    return null;
  }

  const sourceBoundsPt = {
    x: span.originPt.x,
    y,
    width: sourceWidth,
    height,
  };
  const replacementBoundsPt = {
    x: span.originPt.x,
    y,
    width: replacementWidth,
    height,
  };
  const clearanceRectPt = {
    x: span.originPt.x,
    y,
    width:
      Math.max(
        sourceWidth,
        replacementWidth,
      ),
    height,
  };

  return {
    sourceBoundsPt,
    replacementBoundsPt,
    clearanceRectPt,
  };
}

function sameProvenance(
  current:
    ExistingTextSimpleTextOperator,
  expected:
    ExistingTextSimpleTextOperator,
): boolean {
  return (
    current.streamIndex
      === expected.streamIndex
    && current.streamRef
      === expected.streamRef
    && current.operatorIndex
      === expected.operatorIndex
    && current.operator
      === expected.operator
    && current.operatorRange.start
      === expected.operatorRange.start
    && current.operatorRange.end
      === expected.operatorRange.end
    && current.operandRange.start
      === expected.operandRange.start
    && current.operandRange.end
      === expected.operandRange.end
    && current.decodedText
      === expected.decodedText
    && current.encoding
      === expected.encoding
    && current.fontResourceName
      === expected.fontResourceName
    && current.fontSizePt
      === expected.fontSizePt
    && current.textMatrix.every(
      (value, index) =>
        value
        === expected
          .textMatrix[index],
    )
  );
}

function unproved(
  reason:
    ExistingTextVisualClearanceUnprovedReason,
  diagnostics: string[],
  nativeFit?:
    ExistingTextNativeFitDiagnostic,
  fontMetadata?:
    PdfFontMetadata | null,
): ExistingTextVisualClearanceAnalysisResult {
  return {
    status: 'unproved',
    reasons: [reason],
    diagnostics,
    ...(nativeFit
      ? { nativeFit }
      : {}),
    ...(fontMetadata !== undefined ? { fontMetadata } : {}),
  };
}
