import {
  isOperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import type {
  ExistingTextParagraphReplacementMutationInput,
  ExistingTextParagraphReplacementMutationResult,
} from '@/core/existing-text/paragraphTypes';
import type { ExistingTextFitRect } from '@/core/existing-text/fitTypes';
import { reflowParagraphText } from '@/core/existing-text/paragraphReflowEngine';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  resolveBestMatchingStandard14Font,
} from './PdfLibExistingTextFont';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { embedExistingTextLayoutFont, formatSourceTextFill } from './PdfLibExistingTextLayoutFont';
import { applyNativeExistingTextLinesToDocument, replaceExistingTextRowsWithLayout } from './PdfLibExistingTextReplacement';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';

type PdfLibDocument = import('pdf-lib').PDFDocument;
type PdfLibNamespace = Awaited<ReturnType<typeof pdfLib>>;

export async function applyExistingTextParagraphReplacementToDocument(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextParagraphReplacementMutationInput,
): Promise<ExistingTextParagraphReplacementMutationResult> {
  throwIfAborted(
    input.signal,
    'apply existing-text paragraph replacement',
  );

  const { paragraph, intent } = input;
  if (paragraph.revisionId !== input.currentRevisionId || intent.paragraphId !== paragraph.paragraphId ||
      intent.pageIndex !== paragraph.pageIndex || intent.originalText !== paragraph.fullText ||
      paragraph.lines.some(({ span, text }) => span.revisionId !== paragraph.revisionId ||
        span.pageIndex !== paragraph.pageIndex || span.pageId !== paragraph.pageId || span.text !== text)) {
    throw new Error('The paragraph no longer matches the selected page and revision.');
  }
  const originalLineCount = paragraph.lines.length;
  if (intent.layoutMode === 'preserve-source-lines' && !intent.styleOverride && !intent.reflowOptions &&
      intent.replacementText.split(/\r\n?|\n/u).length === originalLineCount) {
    try {
      return await applyParagraphAtOriginalBaselines(document, lib, input);
    } catch (error) {
      if (isOperationCancelledError(error)) throw error;
      // The fixed-position writer prepares all patches before applying them.
      // If a line cannot be rewritten in its slot, reflow the selected object.
    }
  }

  const page = document.getPage(input.paragraph.pageIndex);
  const firstSpan = input.paragraph.lines[0]?.span;
  const content = readExistingTextPageContentStreamsFromDocument(document, input.paragraph.pageIndex, lib, input.signal);
  const sourceRow = firstSpan && resolveIndependentTextRow(content, firstSpan);
  const fontResourceName = sourceRow && 'fragments' in sourceRow
    ? sourceRow.fragments[0].show.provenance.fontResourceName
    : firstSpan?.fontName ?? input.paragraph.fontName ?? 'Helvetica';

  let baseFont: string;
  try {
    const meta = extractPdfFontFromPage(page, fontResourceName, lib);
    baseFont = resolveBestMatchingStandard14Font(meta, fontResourceName);
  } catch {
    baseFont = resolveBestMatchingStandard14Font(null, fontResourceName);
  }

  // Handle styleOverride font family/weight/style if specified
  const style = input.intent.styleOverride;
  if (style) {
    if (style.fontFamily) {
      if (style.fontFamily === 'Times-Roman') {
        baseFont = style.bold && style.italic ? 'Times-BoldItalic' : style.bold ? 'Times-Bold' : style.italic ? 'Times-Italic' : 'Times-Roman';
      } else if (style.fontFamily === 'Courier') {
        baseFont = style.bold && style.italic ? 'Courier-BoldOblique' : style.bold ? 'Courier-Bold' : style.italic ? 'Courier-Oblique' : 'Courier';
      } else {
        baseFont = style.bold && style.italic ? 'Helvetica-BoldOblique' : style.bold ? 'Helvetica-Bold' : style.italic ? 'Helvetica-Oblique' : 'Helvetica';
      }
    } else if (style.bold !== undefined || style.italic !== undefined) {
      const isBold = style.bold ?? baseFont.includes('Bold');
      const isItalic = style.italic ?? (baseFont.includes('Italic') || baseFont.includes('Oblique'));
      if (baseFont.startsWith('Times')) {
        baseFont = isBold && isItalic ? 'Times-BoldItalic' : isBold ? 'Times-Bold' : isItalic ? 'Times-Italic' : 'Times-Roman';
      } else if (baseFont.startsWith('Courier')) {
        baseFont = isBold && isItalic ? 'Courier-BoldOblique' : isBold ? 'Courier-Bold' : isItalic ? 'Courier-Oblique' : 'Courier';
      } else {
        baseFont = isBold && isItalic ? 'Helvetica-BoldOblique' : isBold ? 'Helvetica-Bold' : isItalic ? 'Helvetica-Oblique' : 'Helvetica';
      }
    }
  }

  const embeddedFont = await raceWithAbort(
    embedExistingTextLayoutFont(document, lib, baseFont, intent.replacementText, style?.fontFamily),
    input.signal,
    'embed paragraph replacement font',
  );

  const finalFontSizePt = style?.fontSizePt ?? input.paragraph.fontSizePt;
  const finalLeadingPt = input.intent.reflowOptions?.leadingPt ?? input.paragraph.leadingPt;
  const sourceFill = sourceRow && 'fragments' in sourceRow ? sourceRow.fragments[0].show.placement.fillPaint : null;
  const overrideColor = style?.colorHex ? colorFromHex(style.colorHex, lib) : null;

  // Measure text with exact embedded font metrics
  const measureFn = (text: string, size: number) => {
    try {
      return embeddedFont.widthOfTextAtSize(text, size);
    } catch {
      return text.length * size * 0.52;
    }
  };

  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const visiblePage = {
    left: Math.max(media.x, crop.x), right: Math.min(media.x + media.width, crop.x + crop.width),
    bottom: Math.max(media.y, crop.y), top: Math.min(media.y + media.height, crop.y + crop.height),
  };
  const availableWidth = visiblePage.right - paragraph.boundsPt.x - 1;
  if (!Number.isFinite(availableWidth) || availableWidth < 1) {
    throw new Error('The source paragraph starts outside the visible page.');
  }
  const preserveSingleLine = intent.layoutMode === 'preserve-source-lines' && !intent.reflowOptions &&
    originalLineCount === 1 && !/[\r\n]/u.test(intent.replacementText);
  // Use real embedded-font advances for an ordinary row replacement. A
  // guessed average character width is not permission to move a glyph to
  // another baseline. Existing off-page handling retains an editable draft.
  const measureSingleLine = (text:string,size:number) => embeddedFont.widthOfTextAtSize(text,size);
  const measuredWidth = preserveSingleLine ? (measureSingleLine(intent.replacementText,finalFontSizePt) +
    (style?.letterSpacingPt ?? 0)*Math.max(0,Array.from(intent.replacementText).length-1))*
    (style?.horizontalScalePercent ?? 100)/100 : 0;
  const requestedWidth = input.intent.reflowOptions?.columnWidthPt ?? Math.max(input.paragraph.columnWidthPt,measuredWidth);

  const reflowResult = reflowParagraphText(
    input.paragraph,
    input.intent.replacementText,
    {
      columnWidthPt: Math.min(requestedWidth, availableWidth),
      leadingPt: finalLeadingPt,
      fontSizePt: finalFontSizePt,
      align: style?.align ?? input.intent.reflowOptions?.align,
      horizontalScalePercent: style?.horizontalScalePercent ?? input.intent.reflowOptions?.horizontalScalePercent,
      letterSpacingPt: style?.letterSpacingPt ?? input.intent.reflowOptions?.letterSpacingPt,
    },
    preserveSingleLine ? measureSingleLine : measureFn,
    preserveSingleLine,
  );

  const outsidePage = reflowResult.lines.some(line => {
    if (!line.text.trim()) return false;
    const width = line.alignmentLayout?.effectiveLineWidthPt ?? line.advanceWidthPt;
    return line.baselinePt.x < visiblePage.left || line.baselinePt.x + width > visiblePage.right + 0.1 ||
      line.baselinePt.y + finalFontSizePt > visiblePage.top || line.baselinePt.y - finalFontSizePt * 0.3 < visiblePage.bottom;
  });
  if (outsidePage) throw new Error('The reflowed text would extend off the visible page. Use an editable correction.');

  // Compute union bounding box covering both original paragraph and reflowed text
  const origBounds = input.paragraph.boundsPt;
  const reflowBounds = reflowResult.boundsPt;

  const unionBounds: ExistingTextFitRect = {
    x: Math.min(origBounds.x, reflowBounds.x) - 1,
    y: Math.min(origBounds.y, reflowBounds.y) - 1,
    width: Math.max(origBounds.x + origBounds.width, reflowBounds.x + reflowBounds.width) - Math.min(origBounds.x, reflowBounds.x) + 2,
    height: Math.max(origBounds.y + origBounds.height, reflowBounds.y + reflowBounds.height) - Math.min(origBounds.y, reflowBounds.y) + 2,
  };

  const n = (value: number) => lib.PDFNumber.of(value).toString();
  const drawLines = reflowResult.lines.filter(line => line.text.trim()).map(line => {
    const layout = line.alignmentLayout;
    return [
      `${n(layout?.wordSpacingPt ?? 0)} Tw`,
      `${n(layout?.charSpacingPt ?? 0)} Tc`,
      `${n(layout?.horizontalScalePercent ?? 100)} Tz`,
      `1 0 0 1 ${n(line.baselinePt.x)} ${n(line.baselinePt.y)} Tm`,
      `${embeddedFont.encodeText(line.text)} Tj`,
    ].join('\n');
  });
  const paint = overrideColor ? `${n(overrideColor.red)} ${n(overrideColor.green)} ${n(overrideColor.blue)} rg`
    : formatSourceTextFill(sourceFill, lib);
  // Keep the first baseline and column. Remove original searchable text,
  // leaving table lines, images, backgrounds and unrelated content untouched.
  replaceExistingTextRowsWithLayout(document, lib, {
    spans: paragraph.lines.map(line => line.span), pageIndex: paragraph.pageIndex,
    currentRevisionId: input.currentRevisionId, fontRef: embeddedFont.ref, signal: input.signal,
    draw: alias => ['q', paint,
      'BT', '0 Ts 0 Tr', `${alias} ${n(finalFontSizePt)} Tf`, ...drawLines, 'ET', 'Q'].join('\n'),
  });

  return {
    paragraphId: input.paragraph.paragraphId,
    pageIndex: input.paragraph.pageIndex,
    originalLineCount: input.paragraph.lines.length,
    reflowedLineCount: reflowResult.lines.length,
    originalText: input.paragraph.fullText,
    replacementText: input.intent.replacementText,
    boundsPt: unionBounds,
    mutationStrategy: 'reconstructed-block',
  };
}

async function applyParagraphAtOriginalBaselines(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextParagraphReplacementMutationInput,
): Promise<ExistingTextParagraphReplacementMutationResult> {
  const { paragraph, intent } = input;
  if (paragraph.revisionId !== input.currentRevisionId || intent.paragraphId !== paragraph.paragraphId ||
      intent.pageIndex !== paragraph.pageIndex || intent.originalText !== paragraph.fullText ||
      paragraph.lines.some(({ span, text }) =>
        span.revisionId !== paragraph.revisionId || span.pageIndex !== paragraph.pageIndex ||
        span.pageId !== paragraph.pageId || span.text !== text)) {
    throw new Error('The paragraph no longer matches the selected page and revision.');
  }

  if (intent.styleOverride || intent.reflowOptions) {
    throw new Error('This paragraph edit preserves the source font, spacing and line positions.');
  }
  const sourceLines = intent.replacementText.split(/\r\n?|\n/u);
  if (sourceLines.length !== paragraph.lines.length) {
    throw new Error(`Keep ${paragraph.lines.length} original line entries. Leave an entry blank to clear its text.`);
  }

  const edits = paragraph.lines.flatMap(({ span, text }, index) =>
    sourceLines[index] === text ? [] : [{ span, replacementText: sourceLines[index] }],
  );
  if (edits.length === 0) throw new Error('The paragraph already matches the PDF.');

  await applyNativeExistingTextLinesToDocument(document, lib, {
    edits,
    currentRevisionId: input.currentRevisionId,
    pageIndex: paragraph.pageIndex,
    signal: input.signal,
  });
  return {
    paragraphId: paragraph.paragraphId,
    pageIndex: paragraph.pageIndex,
    originalLineCount: paragraph.lines.length,
    reflowedLineCount: sourceLines.filter((line) => line.trim().length > 0).length,
    originalText: paragraph.fullText,
    replacementText: intent.replacementText,
    boundsPt: paragraph.boundsPt,
    mutationStrategy: 'in-place-lines',
  };
}

function colorFromHex(
  hex: string,
  lib: PdfLibNamespace,
): ReturnType<PdfLibNamespace['rgb']> {
  const normalized = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return lib.rgb(0, 0, 0);
  }
  return lib.rgb(
    Number.parseInt(normalized.slice(0, 2), 16) / 255,
    Number.parseInt(normalized.slice(2, 4), 16) / 255,
    Number.parseInt(normalized.slice(4, 6), 16) / 255,
  );
}
