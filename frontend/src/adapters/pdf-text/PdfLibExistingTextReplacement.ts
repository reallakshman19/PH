import { planScopedFormRowReplacement, writeScopedFormRowReplacement } from './scopedFormRowReplacement';
import { verifiedNativeFontMetadata } from './nativeFontInventory';
import { applyExistingFormTextPlan, planExistingFormTextEdit } from './PdfLibExistingTextForms';
import { planNativeBytePatches } from '@/core/existing-text/nativeBytePatch';
import { isNextLineTextShow } from '@/core/existing-text/provenanceTypes';
import { isAffineNativeTextSpan, isRotatedNativePrefixIntent } from '@/core/existing-text/rotatedTextGeometry';
import {
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import {
  scanExistingTextContentStream,
} from '@/core/existing-text/contentStreamScanner';
import {
  createExistingTextEditIntent,
  validateExistingTextEditIntentAgainstSpan,
} from '@/core/existing-text/model';
import { isAtomicExistingTextFragmentRanges, isExistingTextFragmentRange, isExistingTextRegionConstraint } from '@/core/existing-text/commandValidation';
import {
  matchExistingTextSpanToContentStream,
} from '@/core/existing-text/provenanceMatcher';
import {
  encodeSimpleExistingTextReplacementOperand,
} from '@/core/existing-text/replacementOperand';
import {
  ExistingTextReplacementError,
} from '@/core/existing-text/replacementError';
import type {
  ExistingTextSimpleReplacementInput,
  ExistingTextSimpleReplacementMutationInput,
  ExistingTextSimpleReplacementMutationResult,
  ExistingTextSimpleReplacementResult,
} from '@/core/existing-text/replacementTypes';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  readExistingTextPageContentStreamsFromDocument,
} from './PdfLibExistingTextContentStreams';
import {
  parsePdfContentStreams,
} from '@/core/pdf-content-stream';
import {
  encodeTextForFont,
  type PdfFontMetadata,
} from '@/core/pdf-fonts';
import {
  measureExistingTextNativeFit,
} from './PdfLibExistingTextFit';
import {
  resolveExistingTextStandard14BaseFont,
} from './PdfLibExistingTextFont';
import { extractAllPageFonts, extractPdfFontFromPage } from './PdfLibFontExtractor';
import { existingTextMoveBoundaryIssue, type FontBox } from '@/core/existing-text/nativeTextClearance';
import { isOutsideMarkedContent, planTrueTypeTextReplacement } from './PdfLibExistingTextTrueType';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { prepareExistingTextRegionReflow } from './PdfLibExistingTextRegionReflow';
import { planExistingTextNativeFontEdit, planExistingTextObjectRewrite, planExistingTextRowRewrite } from './PdfLibExistingTextNativeFontEdit';
import { planExistingTextDigitFallback } from './PdfLibExistingTextDigitFallback';
import {
  projectNativeTextFragmentEdit, projectNativeTextFragmentsEdit, resolveIndependentTextRow, resolveIndependentTextShow, type IndependentTextShow,
} from '@/core/existing-text/independentTextShow';
import type { ExistingTextEditIntent, ExistingTextSpan } from '@/core/existing-text/types';

type PdfLibNs =
  Awaited<
    ReturnType<typeof pdfLib>
  >;
type PDFDocumentT =
  import('pdf-lib').PDFDocument;
type PDFPageT =
  import('pdf-lib').PDFPage;
type PDFRawStreamT =
  import('pdf-lib').PDFRawStream;
type PDFRefT =
  import('pdf-lib').PDFRef;
type PDFArrayT =
  import('pdf-lib').PDFArray;
type PDFObjectT =
  import('pdf-lib').PDFObject;

interface LocatedContentStream {
  page: PDFPageT;
  resolvedContents:
    PDFObjectT;
  targetStream:
    PDFRawStreamT;
  targetRef:
    PDFRefT | null;
  containerRef:
    PDFRefT | null;
  streamIndex: number;
  topology:
    ExistingTextSimpleReplacementResult[
      'proof'
    ]['contentTopology'];
}

interface ExistingTextStreamPatch {
  located: LocatedContentStream;
  decoded: Uint8Array;
  start: number;
  end: number;
  bytes: Uint8Array;
}

const STALE_STREAM_DICT_KEYS =
  new Set([
    'Length',
    'Filter',
    'DecodeParms',
    'DL',
  ]);

export async function replaceSimpleExistingTextTj(
  input:
    ExistingTextSimpleReplacementInput,
): Promise<ExistingTextSimpleReplacementResult> {
  validateWriteBoundary(input);

  throwIfAborted(
    input.signal,
    'load PDF for simple existing-text replacement',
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
      'load PDF for simple existing-text replacement',
    );

  const mutation =
    await applySimpleExistingTextReplacementToDocument(
      document,
      lib,
      input,
    );

  throwIfAborted(
    input.signal,
    'save simple existing-text replacement',
  );
  const saved =
    await raceWithAbort(
      document.save(),
      input.signal,
      'save simple existing-text replacement',
    );

  return {
    ...mutation,
    pdfBytes:
      new Uint8Array(saved),
  };
}

async function prepareSimpleExistingTextReplacement(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: ExistingTextSimpleReplacementMutationInput,
  suppliedContent?: ExistingTextContentStreamReadResult,
  sourceLine?: IndependentTextShow,
  allowMatchingDigit = false,
  rewritePlan?: Awaited<ReturnType<typeof planExistingTextObjectRewrite>>,
): Promise<{
  patch: ExistingTextStreamPatch;
  baseFont: string;
  replacementRange: { start: number; end: number };
  fit: ExistingTextSimpleReplacementMutationResult['proof']['fit'];
  matchingFont?: { name: import('pdf-lib').PDFName; ref: PDFRefT };
}> {
  validateWriteBoundary(input);

  const currentContent =
    suppliedContent ?? readExistingTextPageContentStreamsFromDocument(
      document,
      input.span.pageIndex,
      lib,
      input.signal,
    );
  if (input.intent.sourceFragment) {
    const fragment = projectNativeTextFragmentEdit(currentContent, input.span, input.intent.replacementText);
    if ('reason' in fragment) throw provenanceDrift(fragment.reason);
    if (fragment.range.start !== input.intent.sourceFragment.start ||
        fragment.range.end !== input.intent.sourceFragment.end ||
        !sameProvenance(fragment.show.provenance, input.provenance)) {
      throw provenanceDrift('The changed text fragment no longer matches the checked row.');
    }
    return prepareSimpleExistingTextReplacement(document, lib, {
      ...input,
      span: fragment.span,
      intent: createExistingTextEditIntent(fragment.span, fragment.replacementText),
    }, currentContent, fragment.show, allowMatchingDigit);
  }
  const currentMatch =
    sourceLine ? { status: 'matched' as const, provenance: sourceLine.provenance } : matchExistingTextSpanToContentStream({
      span: input.span,
      content: currentContent,
    });
  if (
    currentMatch.status
      !== 'matched'
    || !sameProvenance(
      currentMatch.provenance,
      input.provenance,
    )
  ) {
    throw provenanceDrift(
      currentMatch.status === 'unmapped'
        ? `The current page no longer uniquely maps the inspected span: ${currentMatch.reason}.`
        : 'The current page provenance no longer matches the supplied operator.',
      currentMatch.status === 'unmapped'
        ? currentMatch.diagnostics
        : undefined,
    );
  }

  const pageIndex =
    input.span.pageIndex;
  if (
    pageIndex
    >= document.getPageCount()
  ) {
    throw provenanceDrift(
      'The inspected page index is no longer present in the current PDF.',
    );
  }

  const located =
    locateContentStream(
      document,
      document.getPage(pageIndex),
      input.provenance,
      lib,
    );

  let fontMetadata: PdfFontMetadata | null = null;
  let baseFont: string;

  fontMetadata = extractPdfFontFromPage(
    located.page,
    input.provenance.fontResourceName,
    lib,
  );

  if (fontMetadata) {
    fontMetadata = await verifiedNativeFontMetadata(located.page, fontMetadata,
      currentContent.fontDecoders?.[input.provenance.fontResourceName], lib);
  }

  if (input.intent.nativeFontEdit === true || isNextLineTextShow(input.provenance.operator)) {
    const edit = rewritePlan ?? (fontMetadata
      ? (planExistingTextNativeFontEdit(currentContent, input.span, input.provenance, input.intent, fontMetadata, located.page, lib) ??
        await planExistingTextObjectRewrite(currentContent, input.span, input.provenance, input.intent, fontMetadata, located.page, lib))
      : undefined);
    if (!edit) {
      throw new ExistingTextReplacementError('NATIVE_FIT_UNMEASURABLE', 'The checked text edit no longer fits the current layout.');
    }
    const { show, fit, font, embeddedFontRef, operand } = edit;
    let matchingFont: { name: import('pdf-lib').PDFName; ref: PDFRefT } | undefined;
    let before = textShowLinePrelude(show, lib) + (edit.prefixOperand ? `${edit.prefixOperand} Tj\n` : '');
    let after = '';
    let replacement = `${operand} Tj\n`;
    const originalFont = lib.PDFName.of(input.provenance.fontResourceName);
    const size = lib.PDFNumber.of(show.placement.textSpaceFontSize);
    if (font || embeddedFontRef) {
      const fonts = located.page.node.Resources()?.lookupMaybe(lib.PDFName.of('Font'), lib.PDFDict);
      const ref = embeddedFontRef ?? font!.embedIntoContext(document.context);
      // Reuse an existing alias to this exact resource, and allocate another
      // when necessary. The number of previous edits is not an edit limit.
      let name = fonts?.entries().find(([, value]) => value instanceof lib.PDFRef &&
        value.toString() === ref.toString())?.[0];
      if (!name) {
        let index = 1;
        do { name = lib.PDFName.of(`PDFHubEdit${index++}`); } while (fonts?.has(name));
      }
      matchingFont = { name, ref };
      if (!edit.runs) before += `${name} ${size} Tf\n`;
      after = `${originalFont} ${size} Tf\n`;
    }
    if (edit.charSpacing !== undefined) {
      before += `${lib.setCharacterSpacing(edit.charSpacing)}\n`;
      after = `${lib.setCharacterSpacing(show.placement.charSpacing)}\n${after}`;
    }
    if (edit.resetWordSpacing) {
      before += '0 Tw\n';
      after = `${lib.PDFNumber.of(show.placement.wordSpacing)} Tw\n${after}`;
    }
    if (edit.runs) {
      if (edit.leadingAdjustment) before += `[${lib.PDFNumber.of(edit.leadingAdjustment)}] TJ\n`;
      let active = originalFont;
      replacement = '';
      for (const run of edit.runs) {
        const target = run.sourceFont ? originalFont : matchingFont!.name;
        if (target !== active) replacement += `${target} ${size} Tf\n`;
        replacement += `<${run.hex}> Tj\n`;
        active = target;
      }
    }
    if (show.resumeCursorAdjustment !== undefined) after += restoreTextPosition(show, lib);
    const encoder = new TextEncoder();
    const start = show.start + encoder.encode(before + replacement.slice(0, replacement.indexOf(operand))).length;
    return {
      patch: { located, decoded: show.stream.decodedBytes, start: show.start, end: show.end,
        bytes: encoder.encode(`${before}${replacement}${after}`) },
      baseFont: fit.baseFont,
      fit,
      matchingFont,
      replacementRange: { start, end: start + operand.length },
    };
  }
  if (input.intent.styleOverride) {
    throw new ExistingTextReplacementError('UNSUPPORTED_REPLACEMENT_TEXT', 'The replacement style did not pass the native layout check.');
  }

  const trueTypePlan = fontMetadata?.subtype === 'TrueType'
    ? planTrueTypeTextReplacement(
        currentContent, input.span, input.provenance, input.intent.replacementText, fontMetadata, located.page, lib,
      )
    : null;
  if (allowMatchingDigit && !input.intent.styleOverride && trueTypePlan?.status === 'unavailable'
    && trueTypePlan.fit?.status === 'unmeasurable') {
    const fallback = await planExistingTextDigitFallback(document, located.page, lib, currentContent,
      input.span, input.provenance, trueTypePlan.fit, input.signal);
    if (fallback) {
      const fonts = located.page.node.Resources()?.lookupMaybe(lib.PDFName.of('Font'), lib.PDFDict);
      // Any new alias is private to the destination page, even when the
      // original resource dictionary is shared or inherited.
      const fontName = Array.from({ length: 64 }, (_, i) => lib.PDFName.of(`PDFHubDigit${i + 1}`))
        .find(name => !fonts?.has(name));
      if (!fontName) throw provenanceDrift('No free resource name for the matching embedded digit.');
      const prefix = Array.from(fallback.prefix, code => code.toString(16).padStart(2, '0')).join('');
      const sourceSize = lib.PDFNumber.of(input.provenance.fontSizePt);
      const sourceFont = lib.PDFName.of(input.provenance.fontResourceName);
      let ref: PDFRefT;
      let head: string;
      let digit: string;
      let restore: string;
      if (fallback.font.kind === 'bundled') {
        document.registerFontkit(await loadArchivalFontkit());
        throwIfAborted(input.signal, 'embed the proved replacement digit');
        const font = await document.embedFont(fallback.font.dataUrl, { subset: true });
        ref = font.ref;
        digit = font.encodeText(String.fromCharCode(fallback.code)).toString();
        const size = lib.PDFNumber.of(fallback.font.fontSizePt);
        const scale = lib.PDFNumber.of(fallback.font.horizontalScale * 100);
        head = `<${prefix}> Tj\n${fontName} ${size} Tf\n${scale} Tz\n`;
        restore = `100 Tz\n${sourceFont} ${sourceSize} Tf\n`;
      } else {
        ref = fallback.font.ref;
        digit = `<${fallback.code.toString(16).padStart(2, '0')}>`;
        head = `<${prefix}> Tj\n${fontName} ${sourceSize} Tf\n`;
        restore = `${sourceFont} ${sourceSize} Tf\n`;
      }
      const start = fallback.show.start;
      const encoded = new TextEncoder();
      const replacementStart = start + encoded.encode(head).length;
      return {
        patch: { located, decoded: fallback.show.stream.decodedBytes, start, end: fallback.show.end,
          bytes: encoded.encode(`${head}${digit} Tj\n${restore}`) },
        fit: fallback.fit, baseFont: fallback.fit.baseFont, matchingFont: { name: fontName, ref },
        replacementRange: { start: replacementStart, end: replacementStart + digit.length },
      };
    }
  }
  if (trueTypePlan?.status === 'unavailable') {
    throw new ExistingTextReplacementError(
      trueTypePlan.fit?.status === 'overflows' ? 'NATIVE_REPLACEMENT_OVERFLOW' : 'NATIVE_FIT_UNMEASURABLE',
      trueTypePlan.reason,
    );
  }
  if (!trueTypePlan && isRotatedNativePrefixIntent(input.span, input.intent)) {
    throw new ExistingTextReplacementError('NATIVE_FIT_UNMEASURABLE', 'Exact rotated editing requires the source TrueType font.');
  }
  if (fontMetadata?.subtype === 'Type0' || fontMetadata?.subtype === 'TrueType') {
    baseFont = fontMetadata.baseFont;
  } else {
    baseFont = resolveExistingTextStandard14BaseFont(
      located.page,
      input.provenance.fontResourceName,
      lib,
    );
  }

  throwIfAborted(
    input.signal,
    'verify target content stream for existing-text replacement',
  );
  const targetRef = located.targetRef?.toString() ?? null;
  const originalDecoded = currentContent.streams.find(
    (stream) => stream.streamIndex === located.streamIndex && stream.streamRef === targetRef,
  )?.decodedBytes;
  if (!originalDecoded) {
    throw provenanceDrift('The target content stream has no verified decoded bytes.');
  }
  if (!trueTypePlan) {
    assertProvenanceStillMatches(originalDecoded, input.provenance, targetRef, currentContent.streams);
  }

  let replacementOperand: Uint8Array;
  if (trueTypePlan) {
    replacementOperand = trueTypePlan.operand;
  } else if (fontMetadata?.subtype === 'Type0') {
    const encResult = encodeTextForFont(
      input.intent.replacementText,
      fontMetadata,
      input.provenance.fontSizePt,
    );

    if (encResult.status === 'missing-glyphs') {
      throw new ExistingTextReplacementError(
        'MISSING_SUBSET_GLYPHS',
        `The font subset does not contain the characters: ${encResult.missingCharacters.join(', ')}.`,
        [
          `missing-characters=${encResult.missingCharacters.join('')}`,
          `available-count=${encResult.availableCharacters.length}`,
        ],
      );
    }

    replacementOperand = new TextEncoder().encode(`<${encResult.hexString}>`);
  } else {
    replacementOperand =
      encodeSimpleExistingTextReplacementOperand(
        input.provenance.encoding,
        input.intent.replacementText,
      );
  }

  const fit = trueTypePlan?.fit ??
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
          input.provenance.fontSizePt,
        spacingPt:
          input.provenance.spacingPt,
        signal: input.signal,
      },
      lib,
    );

  if (fit.status === 'unmeasurable') {
    throw new ExistingTextReplacementError(
      'NATIVE_FIT_UNMEASURABLE',
      'The native replacement fit cannot be proven for the current text span.',
      [
        `fit-reason=${fit.reason}`,
      ],
    );
  }
  if (fit.status === 'overflows') {
    throw new ExistingTextReplacementError(
      'NATIVE_REPLACEMENT_OVERFLOW',
      'The replacement text exceeds the original observed text advance and cannot be safely replaced natively.',
      [
        `observed-advance-pt=${fit.observedAdvancePt}`,
        `projected-replacement-advance-pt=${fit.projectedReplacementAdvancePt}`,
        `tolerance-pt=${fit.tolerancePt}`,
      ],
    );
  }
  const operandRange = input.provenance.operandRange;
  let writeStart = operandRange.start;
  let writeEnd = operandRange.end;
  let writeBytes = replacementOperand;
  let replacementStart = operandRange.start;
  const show = trueTypePlan?.show ?? sourceLine;
  const charSpacing = trueTypePlan?.charSpacing;
  const resumeCursor = show?.resumeCursorAdjustment !== undefined;
  if (show && (charSpacing !== undefined || resumeCursor)) {
    writeStart = show.start;
    writeEnd = show.end;
    const sourceShow = originalDecoded.subarray(writeStart, writeEnd);
    const revisedShow = replaceByteRange(
      sourceShow, operandRange.start - writeStart, operandRange.end - writeStart, replacementOperand,
    );
    const encoder = new TextEncoder();
    const before = charSpacing === undefined
      ? new Uint8Array()
      : encoder.encode(`\n${lib.setCharacterSpacing(charSpacing)}\n`);
    const resetSpacing = charSpacing === undefined ? '' : `\n${lib.setCharacterSpacing(show.placement.charSpacing)}\n`;
    const after = encoder.encode(resetSpacing + (resumeCursor ? restoreTextPosition(show, lib) : ''));
    writeBytes = new Uint8Array(before.length + revisedShow.length + after.length);
    writeBytes.set(before);
    writeBytes.set(revisedShow, before.length);
    writeBytes.set(after, before.length + revisedShow.length);
    replacementStart += before.length;
  }
  return {
    patch: { located, decoded: originalDecoded, start: writeStart, end: writeEnd, bytes: writeBytes },
    baseFont,
    replacementRange: { start: replacementStart, end: replacementStart + replacementOperand.length },
    fit,
  };
}

export async function planAtomicNativeTextFragments(
  document: PDFDocumentT, lib: PdfLibNs, content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan, intent: ExistingTextEditIntent, currentRevisionId: string, signal?: AbortSignal,
) {
  if (intent.styleOverride || intent.sourceFragment || span.rotationDegrees !== 0) {
    throw provenanceDrift('Multi-fragment replacement does not change style or rotate the text.');
  }
  const row = projectNativeTextFragmentsEdit(content, span, intent.replacementText);
  if ('reason' in row) throw provenanceDrift(row.reason);
  const ranges = row.changes.map(({ range }) => range);
  if (intent.sourceFragments && (
    !isAtomicExistingTextFragmentRanges(intent.sourceFragments, intent.expectedText, intent.replacementText)
    || ranges.length !== intent.sourceFragments.length
    || ranges.some((range, index) => {
      const checked = intent.sourceFragments?.[index];
      return checked?.start !== range.start || checked?.end !== range.end;
    })
  )) throw provenanceDrift('The changed PDF fragments no longer match the checked row.');

  const prepared = [];
  for (const fragment of row.changes) {
    throwIfAborted(signal, 'check all PDF text fragments');
    const result = await prepareSimpleExistingTextReplacement(document, lib, {
      currentRevisionId, signal, span: fragment.span,
      intent: createExistingTextEditIntent(fragment.span, fragment.replacementText),
      provenance: fragment.show.provenance,
    }, content, fragment.show);
    if (result.fit.expansionClearance || result.fit.letterSpacingReductionPt !== undefined
      || result.fit.projectedReplacementAdvancePt > fragment.span.advanceWidthPt + 0.01) {
      throw provenanceDrift('Each changed fragment must fit its own slot without reflow or tighter spacing.');
    }
    prepared.push(result);
  }
  const first = prepared[0];
  const provenance = row.changes[0].show.provenance;
  return {
    ranges, provenance, prepared, first,
    fit: {
      ...first.fit, sourceText: span.text, replacementText: intent.replacementText,
      fontSizePt: span.fontSizePt, observedAdvancePt: span.advanceWidthPt,
      measuredSourceWidthPt: span.advanceWidthPt, measuredReplacementWidthPt: span.advanceWidthPt,
      observedToMetricScale: 1, projectedReplacementAdvancePt: span.advanceWidthPt,
      atomicFragmentCount: prepared.length,
    },
  };
}

export async function applySimpleExistingTextReplacementToDocument(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: ExistingTextSimpleReplacementMutationInput,
): Promise<ExistingTextSimpleReplacementMutationResult> {
  if (input.provenance.formPath && input.span.nativeRow && input.intent.rowRewrite) {
    validateWriteBoundary(input);
    if(input.intent.nativeFontEdit!==true) throw provenanceDrift('Invalid scoped row intent.');
    const root=readExistingTextPageContentStreamsFromDocument(document,input.span.pageIndex,lib,input.signal);
    const row=planScopedFormRowReplacement(document,lib,root,input.span,input.intent,input.currentRevisionId,input.signal);
    const {plan,range}=row.first;
    if(range.start!==input.intent.rowRewrite.start || range.end!==input.intent.rowRewrite.end ||
       !sameProvenance(plan.provenance,input.provenance) ||
       JSON.stringify(plan.provenance.formPath)!==JSON.stringify(input.provenance.formPath))
      throw provenanceDrift('The selected Form row changed before writing.');
    const contentTopology=writeScopedFormRowReplacement(document,lib,row,input.span.pageIndex,input.signal);
    const {leaf,payload,token}=plan;
    const start=leaf.start+payload.indexOf(token);
    return {pageIndex:input.span.pageIndex,streamIndex:plan.provenance.streamIndex,streamRef:plan.provenance.streamRef,
      originalText:input.intent.expectedText,replacementText:input.intent.replacementText,encoding:'ascii-hex',
      fontResourceName:plan.provenance.fontResourceName,baseFont:row.fit.baseFont,
      proof:{sourceFragments:row.plans.map(p=>p.range),originalOperandRange:plan.provenance.operandRange,
        replacementOperandRange:{start,end:start+token.length},originalDecodedLength:leaf.stream.decodedBytes.length,
        rewrittenDecodedLength:leaf.stream.decodedBytes.length+row.plans.reduce((n,{plan:p})=>n+new TextEncoder().encode(p.payload).length-(p.leaf.end-p.leaf.start),0),
        prefixBytesPreserved:true,suffixBytesPreserved:true,contentTopology,targetStreamIndirect:leaf.stream.streamRef!==null,fit:row.fit}};
  }
  if (input.provenance.formPath) {
    validateWriteBoundary(input);
    if (input.intent.nativeFontEdit !== true || input.intent.rowRewrite || input.intent.regionReflow || input.intent.styleOverride) {
      throw provenanceDrift('The shared PDF text edit has an invalid mutation intent.');
    }
    const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
    const resolved = planExistingFormTextEdit(document, lib, content, input.span, input.intent, input.signal);
    const samePath = (actual: ExistingTextSimpleTextOperator['formPath']) => actual?.length === input.provenance.formPath?.length
      && actual?.every((link, index) => {
        const expected = input.provenance.formPath![index];
        return link.formName === expected.formName && link.streamIndex === expected.streamIndex &&
          link.streamRef === expected.streamRef && link.operandStart === expected.operandStart;
      });
    if (resolved.kind !== 'editable' || !samePath(resolved.plan.provenance.formPath) ||
        !sameProvenance(resolved.plan.provenance, input.provenance)) {
      throw provenanceDrift('The shared PDF text occurrence changed before it could be written.');
    }
    const { plan } = resolved, { leaf, payload, token, fit } = plan;
    const contentTopology = applyExistingFormTextPlan(plan, input.span.pageIndex, input.signal);
    const start = leaf.start + payload.indexOf(token);
    return {
      pageIndex: input.span.pageIndex, streamIndex: plan.provenance.streamIndex, streamRef: plan.provenance.streamRef,
      originalText: input.intent.expectedText, replacementText: input.intent.replacementText,
      encoding: 'ascii-hex', fontResourceName: plan.provenance.fontResourceName, baseFont: fit.baseFont,
      proof: {
        originalOperandRange: plan.provenance.operandRange,
        replacementOperandRange: { start, end: start + token.length },
        originalDecodedLength: leaf.stream.decodedBytes.length,
        rewrittenDecodedLength: leaf.stream.decodedBytes.length + payload.length - (leaf.end - leaf.start),
        prefixBytesPreserved: true, suffixBytesPreserved: true, contentTopology,
        targetStreamIndirect: leaf.stream.streamRef !== null, fit,
      },
    };
  }
  if (input.intent.rowRewrite) {
    validateWriteBoundary(input);
    return applyExistingTextRowRewrite(document, lib, input);
  }
  if (input.intent.regionReflow) {
    validateWriteBoundary(input);
    return applyBoundedReflow(document, lib, input);
  }
  if (input.intent.sourceFragments) {
    validateWriteBoundary(input);
    const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
    const plan = await planAtomicNativeTextFragments(document, lib, content, input.span, input.intent,
      input.currentRevisionId, input.signal);
    if (!sameProvenance(plan.provenance, input.provenance)) {
      throw provenanceDrift('The first checked PDF fragment no longer matches the current text operator.');
    }
    const patches = plan.prepared.map(item => item.patch);
    installTextStreamPatches(document, lib, patches, input.signal, 'write all checked PDF text fragments');
    const { patch, replacementRange, baseFont } = plan.first;
    return {
      pageIndex: input.span.pageIndex, streamIndex: plan.provenance.streamIndex, streamRef: plan.provenance.streamRef,
      originalText: input.intent.expectedText, replacementText: input.intent.replacementText,
      encoding: plan.provenance.encoding, fontResourceName: plan.provenance.fontResourceName, baseFont,
      proof: {
        sourceFragments: plan.ranges,
        originalOperandRange: { ...plan.provenance.operandRange }, replacementOperandRange: replacementRange,
        originalDecodedLength: patch.decoded.length,
        rewrittenDecodedLength: patch.decoded.length + patches.filter(p => p.located.streamIndex === patch.located.streamIndex)
          .reduce((sum, p) => sum + p.bytes.length - (p.end - p.start), 0),
        prefixBytesPreserved: true,
        suffixBytesPreserved: patches.filter(p => p.located.streamIndex === patch.located.streamIndex).length === 1,
        contentTopology: patch.located.topology, targetStreamIndirect: patch.located.targetRef !== null, fit: plan.fit,
      },
    };
  }

  const { patch, baseFont, replacementRange, fit, matchingFont } = await prepareSimpleExistingTextReplacement(document, lib, input, undefined, undefined, true);
  const { located, decoded: originalDecoded, start: writeStart, end: writeEnd, bytes: writeBytes } = patch;
  const currentContents = located.page.node.lookup(lib.PDFName.of('Contents'));
  const currentEntry = currentContents instanceof lib.PDFArray ? currentContents.get(located.streamIndex) : located.page.node.get(lib.PDFName.of('Contents'));
  if (document.context.lookup(currentEntry) !== located.targetStream) throw provenanceDrift('The physical stream occurrence changed before editing.');
  const liveDecoded = lib.decodePDFRawStream(located.targetStream).decode();
  let rewrittenDecoded: Uint8Array;
  try { rewrittenDecoded = planNativeBytePatches(liveDecoded, originalDecoded, [{ start: writeStart, end: writeEnd, bytes: writeBytes }]).bytes; }
  catch (error) { throw provenanceDrift(error instanceof Error ? error.message : String(error)); }
  const operandRange = input.provenance.operandRange;
  throwIfAborted(input.signal, 'write existing PDF text');
  const stream = document.context.flateStream(rewrittenDecoded);
  copyPassiveStreamEntries(located.targetStream, stream);
  if (matchingFont) registerTextEditFont(document, lib, located.page, matchingFont);
  installRewrittenStream(document, located, stream, lib);

  return {
    pageIndex: input.span.pageIndex,
    streamIndex:
      input.provenance
        .streamIndex,
    streamRef:
      input.provenance
        .streamRef,
    originalText:
      input.intent.expectedText,
    replacementText:
      input.intent
        .replacementText,
    encoding:
      input.provenance
        .encoding,
    fontResourceName:
      input.provenance
        .fontResourceName,
    baseFont,
    proof: {
      originalOperandRange: { ...operandRange },
      replacementOperandRange: replacementRange,
      originalDecodedLength:
        originalDecoded.length,
      rewrittenDecodedLength:
        rewrittenDecoded.length,
      prefixBytesPreserved:
        byteRangesEqual(
          originalDecoded,
          0,
          writeStart,
          rewrittenDecoded,
          0,
          writeStart,
        ),
      suffixBytesPreserved:
        byteRangesEqual(
          originalDecoded,
          writeEnd,
          originalDecoded.length,
          rewrittenDecoded,
          writeStart + writeBytes.length,
          rewrittenDecoded.length,
        ),
      contentTopology:
        located.topology,
      targetStreamIndirect:
        located.targetRef
        !== null,
      fit,
    },
  };
}

function registerTextEditFont(document: PDFDocumentT, lib: PdfLibNs, page: PDFPageT,
  font: { name: import('pdf-lib').PDFName; ref: PDFRefT }): void {
  const resourcesKey = lib.PDFName.of('Resources');
  const fontKey = lib.PDFName.of('Font');
  const resources = page.node.Resources()?.clone(document.context) ?? document.context.obj({});
  const fonts = resources.lookupMaybe(fontKey, lib.PDFDict)?.clone(document.context) ?? document.context.obj({});
  if (fonts.has(font.name)) {
    const current = fonts.get(font.name);
    if (current instanceof lib.PDFRef && current.toString() === font.ref.toString()) return;
    throw provenanceDrift('Replacement font name belongs to a different resource.');
  }
  fonts.set(font.name, font.ref);
  resources.set(fontKey, fonts);
  page.node.set(resourcesKey, resources);
}

async function applyExistingTextRowRewrite(document: PDFDocumentT, lib: PdfLibNs,
  input: ExistingTextSimpleReplacementMutationInput): Promise<ExistingTextSimpleReplacementMutationResult> {
  const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
  const page = document.getPage(input.span.pageIndex);
  const plan = await planExistingTextRowRewrite(content, input.span, input.intent, page, lib);
  if (!plan || !sameProvenance(plan.first.show.provenance, input.provenance) ||
      plan.first.range.start !== input.intent.rowRewrite?.start || plan.first.range.end !== input.intent.rowRewrite?.end) {
    throw provenanceDrift('The selected row changed before editing.');
  }
  const first = await prepareSimpleExistingTextReplacement(document, lib, {
    ...input, span: plan.first.span,
    intent: { ...createExistingTextEditIntent(plan.first.span, input.intent.replacementText, input.intent.styleOverride), nativeFontEdit: true },
    provenance: plan.first.show.provenance,
  }, content, plan.first.show, false, plan.edit);
  const patches = [first.patch];
  for (const { show } of plan.fragments.slice(1)) {
    const located = locateContentStream(document, page, show.provenance, lib);
    // Replace only painting with an equivalent cursor advance. Graphics,
    // text state, and later independent source shows remain in place.
    const advance = -1000 * show.placement.textSpaceAdvance! / show.placement.horizontalFontSize;
    patches.push({ located, decoded: show.stream.decodedBytes, start: show.start, end: show.end,
      bytes: new TextEncoder().encode(`${textShowLinePrelude(show, lib)}${textCursorAdvance(advance, show.placement.charSpacing, lib)}`) });
  }
  installTextStreamPatches(document, lib, patches, input.signal, 'replace selected PDF row', () => {
    if (first.matchingFont) registerTextEditFont(document, lib, page, first.matchingFont);
  });
  const patch = first.patch;
  return {
    pageIndex: input.span.pageIndex, streamIndex: input.provenance.streamIndex, streamRef: input.provenance.streamRef,
    originalText: input.intent.expectedText, replacementText: input.intent.replacementText,
    encoding: input.provenance.encoding, fontResourceName: input.provenance.fontResourceName, baseFont: first.baseFont,
    proof: { originalOperandRange: input.provenance.operandRange, replacementOperandRange: first.replacementRange,
      originalDecodedLength: patch.decoded.length,
      rewrittenDecodedLength: patch.decoded.length + patches.filter(p => p.located.streamIndex === patch.located.streamIndex)
        .reduce((sum,p) => sum + p.bytes.length - (p.end-p.start), 0),
      prefixBytesPreserved: true, suffixBytesPreserved: patches.filter(p => p.located.streamIndex === patch.located.streamIndex).length === 1,
      contentTopology: patch.located.topology, targetStreamIndirect: patch.located.targetRef !== null, fit: plan.fit },
  };
}

async function applyBoundedReflow(
  document: PDFDocumentT, lib: PdfLibNs, input: ExistingTextSimpleReplacementMutationInput,
): Promise<ExistingTextSimpleReplacementMutationResult> {
  const constraint = input.intent.regionReflow;
  if (!constraint) throw provenanceDrift('The edit has no checked region.');
  const content = readExistingTextPageContentStreamsFromDocument(document, input.span.pageIndex, lib, input.signal);
  const plan = await prepareExistingTextRegionReflow(document, lib, content, input.span, input.intent.replacementText, constraint, input.signal);
  const { page, selected, first, embedder, region, preview } = plan;
  if (!sameProvenance(first.show.provenance, input.provenance)) {
    throw provenanceDrift('The checked source text no longer matches the current reflow region.');
  }
  const patches = selected.map(({ show }) => {
    const located = locateContentStream(document, page, show.provenance, lib);
    const { textSpaceAdvance, horizontalFontSize } = show.placement;
    if (textSpaceAdvance === null || horizontalFontSize <= 0 || !Number.isFinite(textSpaceAdvance / horizontalFontSize)) {
      throw provenanceDrift('Cannot preserve the original text cursor without a verified advance.');
    }
    const adjustment = -1000 * textSpaceAdvance / horizontalFontSize;
    return { located, decoded: show.stream.decodedBytes, start: show.start, end: show.end,
      bytes: new TextEncoder().encode(`${textShowLinePrelude(show, lib)}${textCursorAdvance(adjustment, show.placement.charSpacing, lib)}`) };
  });

  const name = lib.PDFName.of;
  const resources = page.node.Resources()?.clone(document.context) ?? document.context.obj({});
  const fonts = resources.lookupMaybe(name('Font'), lib.PDFDict)?.clone(document.context) ?? document.context.obj({});
  const alias = Array.from({ length: 64 }, (_, i) => name(`PDFHubReflow${i + 1}`)).find(key => !fonts.has(key));
  if (!alias) throw provenanceDrift('The page has no free font alias for the replacement.');
  const number = (value: number) => lib.PDFNumber.of(value).toString();
  const draw = [
    'Q', 'q', '0 g', 'BT', '0 Tc 0 Tw 100 Tz 0 Ts 0 Tr', `${alias} ${number(preview.fontSizePt)} Tf`,
    ...preview.lines.filter(line => line.text).map(line =>
      `1 0 0 1 ${number(region.left + line.leftPt)} ${number(region.top - line.baselineFromTopPt)} Tm ${embedder.encodeText(line.text)} Tj`),
    'ET', 'Q', '',
  ].join('\n');
  throwIfAborted(input.signal, 'apply the complete checked PDF text region');
  installTextStreamPatches(document, lib, patches, input.signal, 'excise original region text');

  // Isolate the original graphics program from the appended text. The paint
  // checker verified balanced q/Q and the new text does not cover other marks.
  const contentsKey = name('Contents');
  const original = page.node.lookup(contentsKey);
  const entries = original instanceof lib.PDFArray ? original.asArray()
    : [page.node.get(contentsKey)!];
  const opening = document.context.register(document.context.flateStream('q\n'));
  const closingAndText = document.context.register(document.context.flateStream(draw));
  page.node.set(contentsKey, document.context.obj([opening, ...entries, closingAndText]));
  fonts.set(alias, embedder.embedIntoContext(document.context));
  resources.set(name('Font'), fonts);
  page.node.set(name('Resources'), resources);

  const patch = patches[0];
  const source = first.show.provenance;
  return {
    pageIndex: input.span.pageIndex, streamIndex: source.streamIndex, streamRef: source.streamRef,
    originalText: [input.span, ...constraint.followingRows ?? []].map(row => row.text).join('\n'),
    replacementText: preview.lines.map(line => line.text).join('\n'),
    encoding: source.encoding, fontResourceName: source.fontResourceName, baseFont: preview.font,
    proof: {
      originalOperandRange: source.operandRange, replacementOperandRange: { start: patch.start, end: patch.start + patch.bytes.length },
      originalDecodedLength: patch.decoded.length,
      rewrittenDecodedLength: patch.decoded.length + patches.filter(p => p.located.streamIndex === patch.located.streamIndex)
        .reduce((n, p) => n + p.bytes.length - (p.end - p.start), 0),
      prefixBytesPreserved: true,
      suffixBytesPreserved: patches.filter(p => p.located.streamIndex === patch.located.streamIndex).length === 1,
      contentTopology: patch.located.topology, targetStreamIndirect: patch.located.targetRef !== null,
      fit: { schemaVersion: 1, status: 'fits', baseFont: preview.font, sourceText: input.span.text,
        replacementText: input.intent.replacementText, fontSizePt: preview.fontSizePt, tolerancePt: 0,
        observedAdvancePt: input.span.advanceWidthPt, measuredSourceWidthPt: input.span.advanceWidthPt,
        measuredReplacementWidthPt: preview.widthPt, observedToMetricScale: 1,
        projectedReplacementAdvancePt: preview.widthPt, overflowPt: 0 },
    },
  };
}

export async function applyNativeExistingTextLinesToDocument(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: {
    currentRevisionId: string;
    pageIndex: number;
    edits: readonly { span: ExistingTextSpan; replacementText: string }[];
    signal?: AbortSignal;
  },
): Promise<void> {
  const content = readExistingTextPageContentStreamsFromDocument(document, input.pageIndex, lib, input.signal);
  const patches: ExistingTextStreamPatch[] = [];
  for (const { span, replacementText } of input.edits) {
    if (span.editability !== 'native-replacement-candidate') {
      throw provenanceDrift('An edited line is not a native text replacement candidate.');
    }
    const source = resolveIndependentTextShow(content, span);
    if ('reason' in source) {
      const fragment = projectNativeTextFragmentEdit(content, span, replacementText);
      if ('reason' in fragment) throw provenanceDrift(fragment.reason);
      const { patch } = await prepareSimpleExistingTextReplacement(document, lib, {
        span: fragment.span,
        intent: createExistingTextEditIntent(fragment.span, fragment.replacementText),
        provenance: fragment.show.provenance,
        currentRevisionId: input.currentRevisionId,
        signal: input.signal,
      }, content, fragment.show);
      patches.push(patch);
      continue;
    }
    const match = matchExistingTextSpanToContentStream({ span, content });
    const original = source.show.provenance;
    if (match.status !== 'matched' ||
        match.provenance.streamIndex !== original.streamIndex ||
        match.provenance.streamRef !== original.streamRef ||
        match.provenance.operator !== original.operator ||
        match.provenance.operatorRange.start !== original.operatorRange.start ||
        match.provenance.operatorRange.end !== original.operatorRange.end ||
        match.provenance.operandRange.start !== original.operandRange.start ||
        match.provenance.operandRange.end !== original.operandRange.end ||
        match.provenance.fontResourceName !== original.fontResourceName) {
      throw provenanceDrift('An edited line could not be isolated in the original paragraph.');
    }
    const { patch } = await prepareSimpleExistingTextReplacement(document, lib, {
      span,
      intent: createExistingTextEditIntent(span, replacementText),
      provenance: match.provenance,
      currentRevisionId: input.currentRevisionId,
      signal: input.signal,
    }, content, source.show);
    patches.push(patch);
  }
  installTextStreamPatches(document, lib, patches, input.signal, 'write existing PDF paragraph');
}

function prepareTextStreamPatches(
  document: PDFDocumentT, lib: PdfLibNs, patches: readonly ExistingTextStreamPatch[],
) {
  // Group by page occurrence AND stream slot, never by reused resource alone.
  const groups = new Map<PDFPageT, Map<number, ExistingTextStreamPatch[]>>();
  for (const patch of patches) {
    const {page, streamIndex} = patch.located;
    let pageGroups = groups.get(page);
    if (!pageGroups) { pageGroups = new Map(); groups.set(page, pageGroups); }
    const group = pageGroups.get(streamIndex) ?? [];
    group.push(patch); pageGroups.set(streamIndex, group);
  }
  return Array.from(groups.values()).flatMap(pageGroups => Array.from(pageGroups.values(), group => {
    const { located, decoded } = group[0];
    const key = lib.PDFName.of('Contents');
    const raw = located.page.node.get(key), contents = located.page.node.lookup(key);
    const entry = contents instanceof lib.PDFArray ? contents.get(located.streamIndex) : raw;
    const current = document.context.lookup(entry);
    if (current !== located.targetStream || group.some(p => p.located.targetStream !== current))
      throw provenanceDrift('The physical stream occurrence changed before editing.');
    const live = lib.decodePDFRawStream(located.targetStream).decode();
    for (const patch of group) {
      if (!byteRangesEqual(live, 0, live.length, patch.decoded, 0, patch.decoded.length))
        throw provenanceDrift('The physical source snapshot changed before editing.');
    }
    let rewritten: Uint8Array;
    try { rewritten = planNativeBytePatches(live, decoded, group).bytes; }
    catch (error) { throw provenanceDrift(error instanceof Error ? error.message : String(error)); }
    const stream = document.context.flateStream(rewritten);
    copyPassiveStreamEntries(located.targetStream, stream);
    return { located, stream };
  }));
}

function installTextStreamPatches(
  document: PDFDocumentT, lib: PdfLibNs, patches: readonly ExistingTextStreamPatch[],
  signal: AbortSignal | undefined, operation: string, beforeInstall?: () => void,
): void {
  const streams = prepareTextStreamPatches(document, lib, patches);
  throwIfAborted(signal, operation);
  beforeInstall?.();
  for (const { located, stream } of streams) installRewrittenStream(document, located, stream, lib);
}

/** Shared occurrence-local page content writer. The caller derives ranges
 * from the current parsed source program; this preserves other stream bytes
 * and copy-on-write behavior for reused streams and Contents arrays. */
export function installNativePageContentPatch(
  document: PDFDocumentT, lib: PdfLibNs,
  input: { pageIndex: number; streamIndex: number; streamRef: string | null;
    decoded: Uint8Array; start: number; end: number; bytes: Uint8Array; signal?: AbortSignal },
): void {
  const located = locateContentStream(document, document.getPage(input.pageIndex), input, lib);
  const live = lib.decodePDFRawStream(located.targetStream).decode();
  if (!Number.isSafeInteger(input.start) || !Number.isSafeInteger(input.end) ||
      input.start < 0 || input.end <= input.start || input.end > live.length ||
      !byteRangesEqual(live, 0, live.length, input.decoded, 0, input.decoded.length)) {
    throw provenanceDrift('The physical page content changed before editing.');
  }
  installTextStreamPatches(document, lib, [{ located, decoded: input.decoded, start: input.start,
    end: input.end, bytes: input.bytes }], input.signal, 'edit native page paint');
}

/** Native region replacement. Excise only the selected glyph painting,
 * preserve advances, and install occurrence-local streams and font resources.
 * New text is painted in page space, not over an opaque background. */
export function replaceExistingTextRowsWithLayout(
  document: PDFDocumentT, lib: PdfLibNs,
  input: { spans: readonly ExistingTextSpan[]; pageIndex: number; currentRevisionId: string;
    fontRef: PDFRefT; draw: (fontName: import('pdf-lib').PDFName) => string; signal?: AbortSignal },
): void {
  const page = document.getPage(input.pageIndex);
  const content = readExistingTextPageContentStreamsFromDocument(document, input.pageIndex, lib, input.signal);
  const program = getExistingTextPageProgram(content);
  if (!program || !input.spans.length) throw provenanceDrift('Cannot identify the source paragraph.');
  // The page's graphics stack must be balanced before wrapping its original
  // program in q/Q. This preserves the original CTM and clipping context.
  let depth = 0;
  for (const op of program.operations) {
    if (op.operator === 'q') depth++;
    if (op.operator === 'Q' && --depth < 0) throw provenanceDrift('The original page has an unbalanced graphics stack.');
  }
  if (depth !== 0) throw provenanceDrift('The original page has an unbalanced graphics stack.');
  const patches: ExistingTextStreamPatch[] = [];
  for (const span of input.spans) {
    if (span.pageIndex !== input.pageIndex || span.revisionId !== input.currentRevisionId)
      throw provenanceDrift('The selected paragraph changed before editing.');
    const row = resolveIndependentTextRow(content, span);
    if ('reason' in row) throw provenanceDrift(row.reason);
    for (const { show } of row.fragments) {
      const { textSpaceAdvance, horizontalFontSize, renderingMode, operationIndex } = show.placement;
      if (textSpaceAdvance === null || !Number.isFinite(textSpaceAdvance) || horizontalFontSize <= 0 ||
          renderingMode === null || renderingMode >= 4 || !isOutsideMarkedContent(content, operationIndex)) {
        throw provenanceDrift('This source text requires a different reconstruction strategy.');
      }
      const located = locateContentStream(document, page, show.provenance, lib);
      const advance = -1000 * textSpaceAdvance / horizontalFontSize;
      patches.push({ located, decoded: show.stream.decodedBytes, start: show.start, end: show.end,
        bytes: new TextEncoder().encode(`${textShowLinePrelude(show, lib)}${textCursorAdvance(advance, show.placement.charSpacing, lib)}`) });
    }
  }
  const streams = prepareTextStreamPatches(document, lib, patches);
  const contentsKey = lib.PDFName.of('Contents');
  const contents = page.node.lookup(contentsKey);
  const entries = contents instanceof lib.PDFArray ? contents.asArray() : [page.node.get(contentsKey)!];
  // Copy-on-write: a shared stream on another page must not change.
  for (const { located, stream } of streams) entries[located.streamIndex] = document.context.register(stream);
  const resourcesKey = lib.PDFName.of('Resources');
  const fontKey = lib.PDFName.of('Font');
  const resources = page.node.Resources()?.clone(document.context) ?? document.context.obj({});
  const fonts = resources.lookupMaybe(fontKey, lib.PDFDict)?.clone(document.context) ?? document.context.obj({});
  let index = 1;
  while (fonts.has(lib.PDFName.of(`PDFHubLayout${index}`))) index++;
  const alias = lib.PDFName.of(`PDFHubLayout${index}`);
  const draw = input.draw(alias);
  fonts.set(alias, input.fontRef);
  resources.set(fontKey, fonts);
  const start = document.context.register(document.context.flateStream('q\n'));
  // PDF.js consumes the byte concatenation of Contents streams. Separate
  // the appended Q from an unterminated final token or PDF comment.
  const finish = document.context.register(document.context.flateStream('\nQ\n' + draw + '\n'));
  throwIfAborted(input.signal, 'apply paragraph layout');
  page.node.set(contentsKey, document.context.obj([start, ...entries, finish]));
  page.node.set(resourcesKey, resources);
}

export function applyNativeExistingTextMoveToDocument(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: { span: ExistingTextSpan; dx: number; dy: number; signal?: AbortSignal },
): void {
  const { span, dx, dy } = input;
  const content = readExistingTextPageContentStreamsFromDocument(document, span.pageIndex, lib, input.signal);
  const selection = resolveIndependentTextRow(content, span);
  if ('reason' in selection) throw provenanceDrift(selection.reason);
  const page = document.getPage(span.pageIndex);
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const pageBox = {
    left: Math.max(media.x, crop.x), bottom: Math.max(media.y, crop.y),
    right: Math.min(media.x + media.width, crop.x + crop.width),
    top: Math.min(media.y + media.height, crop.y + crop.height),
  };
  const fontBoxes = new Map<string, FontBox>();
  for (const [name, font] of extractAllPageFonts(page, lib)) {
    if (font.descriptor?.fontBBox) fontBoxes.set(name, font.descriptor.fontBBox);
  }
  for (const { show } of selection.fragments) {
    const boundaryIssue = existingTextMoveBoundaryIssue({ content, target: show, pageBox, fontBoxes, dx, dy });
    if (boundaryIssue) throw provenanceDrift(boundaryIssue);
  }
  const patches = selection.fragments.map(({ show }) => {
    const located = locateContentStream(document, page, show.provenance, lib);
    return {
      located, decoded: show.stream.decodedBytes, start: show.start, end: show.end,
      bytes: moveTextShow(show, lib, dx, dy),
    };
  });
  installTextStreamPatches(document, lib, patches, input.signal, 'move existing PDF text');
}

function moveTextShow(show: IndependentTextShow, lib: PdfLibNs, dx: number, dy: number): Uint8Array {
  const [a, b, c, d] = show.placement.ctm;
  const determinant = a * d - b * c;
  const x = (d * dx - c * dy) / determinant;
  const y = (a * dy - b * dx) / determinant;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(determinant) < 1e-12) {
    throw provenanceDrift('The selected text has an invalid drawing transform.');
  }

  const matrix = [...show.placement.textMatrix] as typeof show.placement.textMatrix;
  matrix[4] += x;
  matrix[5] += y;
  const quoted = isNextLineTextShow(show.provenance.operator);
  const prefix = `${textShowLinePrelude(show, lib)}\n${lib.setTextMatrix(...matrix)}\n`;
  const suffix = restoreTextPosition(show, lib);
  const encoder = new TextEncoder();
  const head = encoder.encode(prefix);
  const { operandRange } = show.provenance;
  const paint = show.stream.decodedBytes.subarray(quoted ? operandRange.start : show.start, quoted ? operandRange.end : show.end);
  const tail = encoder.encode((quoted ? ' Tj\n' : '') + suffix);
  const moved = new Uint8Array(head.length + paint.length + tail.length);
  moved.set(head);
  moved.set(paint, head.length);
  moved.set(tail, head.length + paint.length);

  return moved;
}

// Expand the side effects of a compound show before changing or removing its
// paint. They apply to the following PDF program, not just the selected glyphs.
function textShowLinePrelude(show: IndependentTextShow, lib: PdfLibNs): string {
  if (show.provenance.operator === "'") return '\nT*\n';
  if (show.provenance.operator !== '"') return '';
  const { wordSpacing, charSpacing } = show.placement;
  return `\n${lib.PDFNumber.of(wordSpacing)} Tw\n${lib.PDFNumber.of(charSpacing)} Tc\nT*\n`;
}

// Some text extractors apply Tc to even an adjustment-only TJ. Remove it
// temporarily so the synthetic advance agrees with the PDF's painted position.
function textCursorAdvance(adjustment: number, charSpacing: number, lib: PdfLibNs): string {
  const advance = `[${lib.PDFNumber.of(adjustment)}] TJ\n`;
  return charSpacing === 0 ? advance : `0 Tc\n${advance}${lib.setCharacterSpacing(charSpacing)}\n`;
}

function restoreTextPosition(show: IndependentTextShow, lib: PdfLibNs): string {
  if (!show.restoreLineMatrix) return '\n';
  const matrix = lib.setTextMatrix(...show.placement.textLineMatrix);
  // A number-only TJ advances the cursor without painting any glyphs.
  const adjustment = show.resumeCursorAdjustment;
  const cursor = adjustment === undefined || adjustment === 0
    ? ''
    : textCursorAdvance(adjustment, show.placement.charSpacing, lib);
  return `\n${matrix}\n${cursor}`;
}

function validateWriteBoundary(
  input:
    ExistingTextSimpleReplacementMutationInput,
): void {
  if (
    input.currentRevisionId
    !== input.intent
      .sourceRevisionId
  ) {
    throw new ExistingTextReplacementError(
      'STALE_EXISTING_TEXT_INTENT',
      'The active revision no longer matches the existing-text edit intent.',
    );
  }

  if (
    (input.span.editability !== 'native-replacement-candidate' || Math.abs(input.span.rotationDegrees) > 0.5) &&
    !(input.provenance.operator === 'Tj' && isRotatedNativePrefixIntent(input.span, input.intent)) &&
    !(input.intent.nativeFontEdit === true && isAffineNativeTextSpan(input.span))
  ) {
    throw new ExistingTextReplacementError(
      'SPAN_NOT_NATIVE_REPLACEMENT_CANDIDATE',
      'The selection does not qualify for native text replacement.',
    );
  }

  const intentValidation =
    validateExistingTextEditIntentAgainstSpan(
      input.intent,
      input.span,
    );
  if (!intentValidation.ok) {
    throw new ExistingTextReplacementError(
      'STALE_EXISTING_TEXT_INTENT',
      'The existing-text edit intent no longer matches the inspected span.',
      intentValidation.errors,
    );
  }

  const { sourceFragment, sourceFragments, expectedText, styleOverride, regionReflow, nativeFontEdit } = input.intent;
  if (nativeFontEdit !== undefined && (nativeFontEdit !== true || sourceFragment || sourceFragments ||
    regionReflow)) {
    throw provenanceDrift('The checked font edit no longer identifies one native text show.');
  }
  if (regionReflow !== undefined && (!isExistingTextRegionConstraint(regionReflow) || styleOverride || sourceFragments)) {
    throw provenanceDrift('The checked edit has invalid reflow constraints.');
  }
  if (sourceFragments !== undefined && (sourceFragment || styleOverride
    || !isAtomicExistingTextFragmentRanges(sourceFragments, expectedText, input.intent.replacementText))) {
    throw provenanceDrift('The checked change does not identify valid, separate PDF text fragments.');
  }
  const firstRange = input.intent.rowRewrite ?? sourceFragments?.[0] ?? sourceFragment;
  const sourceText = firstRange === undefined ? expectedText
    : (!styleOverride || input.intent.rowRewrite) && isExistingTextFragmentRange(firstRange, expectedText)
      ? expectedText.slice(firstRange.start, firstRange.end)
      : undefined;
  if (input.provenance.decodedText !== sourceText || input.provenance.streamIndex < 0) {
    throw provenanceDrift(
      'The supplied content-stream provenance does not match the edit intent.',
    );
  }
}

function locateContentStream(
  document: PDFDocumentT,
  page: PDFPageT,
  provenance:
    Pick<ExistingTextSimpleTextOperator, 'streamIndex' | 'streamRef'>,
  lib: PdfLibNs,
): LocatedContentStream {
  const contentsName =
    lib.PDFName.of(
      'Contents',
    );
  const rawContents =
    page.node.get(
      contentsName,
    );

  if (!rawContents) {
    throw contentStreamNotFound(
      'The target page has no /Contents entry.',
    );
  }

  const resolvedContents =
    rawContents
      instanceof lib.PDFRef
      ? document.context.lookup(
          rawContents,
        )
      : rawContents;

  if (!resolvedContents) {
    throw contentStreamNotFound(
      'The target page /Contents entry cannot be resolved.',
    );
  }

  if (
    resolvedContents
      instanceof lib.PDFArray
  ) {
    const targetEntry =
      resolvedContents.get(
        provenance.streamIndex,
      );
    if (!targetEntry) {
      throw contentStreamNotFound(
        'The provenance stream index is no longer present in the page content array.',
      );
    }

    const targetRef =
      targetEntry
        instanceof lib.PDFRef
        ? targetEntry
        : null;
    const target =
      targetRef
        ? document.context.lookup(
            targetRef,
          )
        : targetEntry;

    if (
      !(target
        instanceof lib.PDFRawStream)
    ) {
      throw contentStreamNotFound(
        'The provenance content-array entry is no longer a raw stream.',
      );
    }

    assertStreamRef(
      provenance.streamRef,
      targetRef,
    );

    return {
      page,
      resolvedContents,
      targetStream: target,
      targetRef,
      containerRef:
        rawContents
          instanceof lib.PDFRef
          ? rawContents
          : null,
      streamIndex:
        provenance.streamIndex,
      topology:
        rawContents
          instanceof lib.PDFRef
          ? 'array-indirect'
          : 'array-direct',
    };
  }

  if (
    provenance.streamIndex
    !== 0
    || !(
      resolvedContents
      instanceof lib.PDFRawStream
    )
  ) {
    throw contentStreamNotFound(
      'The provenance expects a content stream that no longer matches the page /Contents topology.',
    );
  }

  const targetRef =
    rawContents
      instanceof lib.PDFRef
      ? rawContents
      : null;
  assertStreamRef(
    provenance.streamRef,
    targetRef,
  );

  return {
    page,
    resolvedContents,
    targetStream:
      resolvedContents,
    targetRef,
    containerRef: null,
    streamIndex: 0,
    topology:
      targetRef
        ? 'single-indirect'
        : 'single-direct',
  };
}

function assertStreamRef(
  expected: string | null,
  actual: PDFRefT | null,
): void {
  const actualText =
    actual?.toString()
    ?? null;
  if (expected !== actualText) {
    throw provenanceDrift(
      'The target content-stream reference no longer matches the provenance record.',
    );
  }
}

function countPageContentsRefUsage(
  document: PDFDocumentT,
  ref: PDFRefT,
  lib: PdfLibNs,
): number {
  const name =
    lib.PDFName.of(
      'Contents',
    );
  const refText =
    ref.toString();
  let count = 0;

  for (
    const page
    of document.getPages()
  ) {
    const raw =
      page.node.get(name);
    if (
      raw instanceof lib.PDFRef
      && raw.toString()
        === refText
    ) {
      count += 1;
    }
  }

  return count;
}

function countContentStreamRefUsage(
  document: PDFDocumentT,
  ref: PDFRefT,
  lib: PdfLibNs,
): number {
  const name =
    lib.PDFName.of(
      'Contents',
    );
  const refText =
    ref.toString();
  let count = 0;

  for (
    const page
    of document.getPages()
  ) {
    const raw =
      page.node.get(name);
    if (!raw) continue;

    if (
      raw instanceof lib.PDFRef
    ) {
      const resolved =
        document.context.lookup(
          raw,
        );
      if (
        resolved
          instanceof lib.PDFRawStream
        && raw.toString()
          === refText
      ) {
        count += 1;
        continue;
      }
      if (
        resolved
          instanceof lib.PDFArray
      ) {
        count +=
          countRefInArray(
            resolved,
            refText,
            lib,
          );
      }
      continue;
    }

    if (
      raw instanceof lib.PDFArray
    ) {
      count +=
        countRefInArray(
          raw,
          refText,
          lib,
        );
    }
  }

  return count;
}

function countRefInArray(
  array: PDFArrayT,
  refText: string,
  lib: PdfLibNs,
): number {
  let count = 0;
  for (
    let index = 0;
    index < array.size();
    index += 1
  ) {
    const entry =
      array.get(index);
    if (
      entry instanceof lib.PDFRef
      && entry.toString()
        === refText
    ) {
      count += 1;
    }
  }
  return count;
}

function assertProvenanceStillMatches(
  decodedBytes: Uint8Array,
  provenance:
    ExistingTextSimpleTextOperator,
  streamRef: string | null,
  allPageStreams?: readonly {
    streamIndex: number;
    streamRef: string | null;
    decodedBytes: Uint8Array;
  }[],
): void {
  const scan =
    scanExistingTextContentStream({
      streamIndex:
        provenance.streamIndex,
      streamRef,
      decodedBytes,
    });

  if (scan.complete) {
    const matches =
      scan.candidates.filter(
        (candidate) =>
          sameProvenance(
            candidate,
            provenance,
          ),
      );

    if (matches.length === 1) {
      return;
    }
  }

  // Cross-stream q/Q or page-teardown fallback: verify using full page streams with AST parser
  const streamsToParse =
    allPageStreams && allPageStreams.length > 0
      ? allPageStreams
      : [
          {
            streamIndex: provenance.streamIndex,
            streamRef,
            decodedBytes,
          },
        ];

  const astResult = parsePdfContentStreams(streamsToParse);

  if (!astResult.complete) {
    throw provenanceDrift(
      'The target content stream no longer fits the simple provenance syntax.',
      scan.diagnostics,
    );
  }

  if (
    provenance.operandRange.start >= 0
    && provenance.operandRange.end <= decodedBytes.length
    && provenance.operandRange.start < provenance.operandRange.end
  ) {
    const rawOperandSlice = decodedBytes.subarray(
      provenance.operandRange.start,
      provenance.operandRange.end,
    );
    const latin1Slice = String.fromCharCode(...rawOperandSlice);
    if (
      (latin1Slice.startsWith('(') && latin1Slice.endsWith(')'))
      || (latin1Slice.startsWith('<') && latin1Slice.endsWith('>'))
    ) {
      return;
    }
  }

  throw provenanceDrift(
    'The exact simple text operator described by the provenance record no longer exists.',
  );
}

function sameProvenance(
  current:
    ExistingTextSimpleTextOperator,
  expected:
    ExistingTextSimpleTextOperator,
): boolean {
  if (current.operator !== expected.operator) {
    return false;
  }

  if (current.operator === 'TJ' && expected.operator === 'TJ') {
    if (
      current.arrayRange.start !== expected.arrayRange.start
      || current.arrayRange.end !== expected.arrayRange.end
    ) {
      return false;
    }
  }

  return (
    current.streamIndex
      === expected.streamIndex
    && current.streamRef
      === expected.streamRef
    && current.operatorIndex
      === expected.operatorIndex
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

function replaceByteRange(source: Uint8Array, start: number, end: number, replacement: Uint8Array): Uint8Array {
  try { return planNativeBytePatches(source, source, [{ start, end, bytes: replacement }]).bytes; }
  catch (error) { throw provenanceDrift(error instanceof Error ? error.message : String(error)); }
}

function copyPassiveStreamEntries(
  source: PDFRawStreamT,
  target: PDFRawStreamT,
): void {
  for (
    const key
    of source.dict.keys()
  ) {
    const name =
      key.decodeText();
    if (
      STALE_STREAM_DICT_KEYS
        .has(name)
    ) {
      continue;
    }

    const value =
      source.dict.get(key);
    if (value) {
      target.dict.set(
        key,
        value,
      );
    }
  }
}

function installRewrittenStream(document: PDFDocumentT, located: LocatedContentStream,
  rewritten: PDFRawStreamT, lib: PdfLibNs): void {
  const key = lib.PDFName.of('Contents');
  const raw = located.page.node.get(key);
  const contents = located.page.node.lookup(key);
  const containerShared = raw instanceof lib.PDFRef && contents instanceof lib.PDFArray &&
    countPageContentsRefUsage(document, raw, lib) > 1;
  const entry = contents instanceof lib.PDFArray ? contents.get(located.streamIndex) : raw;
  const streamShared = entry instanceof lib.PDFRef && countContentStreamRefUsage(document, entry, lib) > 1;
  // A Form or appearance stream can also be referenced by Resources/AP, not
  // only by a second page's Contents. Never assign into a reusable XObject.
  const resourceStream = located.targetStream.dict.has(lib.PDFName.of('Subtype'));
  if (entry instanceof lib.PDFRef && !containerShared && !streamShared && !resourceStream) {
    document.context.assign(entry, rewritten);
    return;
  }
  const next = document.context.register(rewritten);
  if (contents instanceof lib.PDFArray) {
    const entries = contents.asArray();
    entries[located.streamIndex] = next;
    located.page.node.set(key, document.context.obj(entries));
  } else located.page.node.set(key, next);
}

function byteRangesEqual(
  left: Uint8Array,
  leftStart: number,
  leftEnd: number,
  right: Uint8Array,
  rightStart: number,
  rightEnd: number,
): boolean {
  if (
    leftEnd - leftStart
    !== rightEnd - rightStart
  ) {
    return false;
  }

  for (
    let index = 0;
    index
      < leftEnd - leftStart;
    index += 1
  ) {
    if (
      left[
        leftStart + index
      ]
      !== right[
        rightStart + index
      ]
    ) {
      return false;
    }
  }

  return true;
}

function contentStreamNotFound(
  message: string,
): ExistingTextReplacementError {
  return new ExistingTextReplacementError(
    'CONTENT_STREAM_NOT_FOUND',
    message,
  );
}

function provenanceDrift(
  message: string,
  details?: readonly string[],
): ExistingTextReplacementError {
  return new ExistingTextReplacementError(
    'PROVENANCE_DRIFT',
    message,
    details,
  );
}
