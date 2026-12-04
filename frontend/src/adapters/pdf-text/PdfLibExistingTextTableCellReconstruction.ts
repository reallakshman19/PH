import {
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import type {
  ExistingTextTableCellMutationInput,
  ExistingTextTableCellMutationResult,
} from '@/core/existing-text/tableCellTypes';
import { computeTableCellFit } from '@/core/existing-text/tableCellFitEngine';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  resolveBestMatchingStandard14Font,
} from './PdfLibExistingTextFont';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { embedExistingTextLayoutFont, formatSourceTextFill } from './PdfLibExistingTextLayoutFont';
import { replaceExistingTextRowsWithLayout } from './PdfLibExistingTextReplacement';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';

type PdfLibDocument = import('pdf-lib').PDFDocument;
type PdfLibNamespace = Awaited<ReturnType<typeof pdfLib>>;

export async function applyExistingTextTableCellReplacementToDocument(
  document: PdfLibDocument,
  lib: PdfLibNamespace,
  input: ExistingTextTableCellMutationInput,
): Promise<ExistingTextTableCellMutationResult> {
  throwIfAborted(
    input.signal,
    'apply existing-text table cell replacement',
  );

  const { span, cell } = input;
  if (!cell.spanIds.includes(span.id) || ![cell.bounds.x, cell.bounds.y, cell.bounds.width, cell.bounds.height].every(Number.isFinite) ||
      !(cell.bounds.width > 0 && cell.bounds.height > 0) ||
      span.originPt.x < cell.bounds.x - 0.5 || span.originPt.x > cell.bounds.x + cell.bounds.width + 0.5 ||
      span.originPt.y < cell.bounds.y - 0.5 || span.originPt.y > cell.bounds.y + cell.bounds.height + 0.5) {
    throw new Error('The selected text does not belong to this table cell.');
  }
  if (span.direction === 'ttb' || Math.abs(span.rotationDegrees) > 0.5 || span.skewCosine > 0.01) {
    throw new Error('Use the source text editor to preserve this cell’s text transform.');
  }
  const requestedScalePercent = input.horizontalScalingPercent ?? input.styleOverride?.horizontalScalePercent;
  if (requestedScalePercent !== undefined &&
      (!Number.isFinite(requestedScalePercent) || requestedScalePercent < 25 || requestedScalePercent > 250)) {
    throw new Error('Horizontal scaling must be between 25% and 250%.');
  }

  const page = document.getPage(input.span.pageIndex);
  const source = resolveIndependentTextRow(readExistingTextPageContentStreamsFromDocument(document,input.span.pageIndex,lib,input.signal), input.span);
  if ('reason' in source) throw new Error(source.reason);
  const fontResourceName = source.fragments[0].show.provenance.fontResourceName;

  let baseFont: string;
  try {
    const meta = extractPdfFontFromPage(page, fontResourceName, lib);
    baseFont = resolveBestMatchingStandard14Font(meta, fontResourceName);
  } catch {
    baseFont = resolveBestMatchingStandard14Font(null, fontResourceName);
  }

  // Handle styleOverride
  const style = input.styleOverride;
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

  const embeddedFont = await embedExistingTextLayoutFont(document, lib, baseFont, input.replacementText, style?.fontFamily);

  const measureWidthFn = (txt: string, size: number) => embeddedFont.widthOfTextAtSize(txt, size);
  const baseFontSize = style?.fontSizePt ?? input.span.fontSizePt;

  const fit = computeTableCellFit(
    input.cell,
    input.replacementText,
    measureWidthFn,
    baseFontSize,
    {
      preferredAlignment: input.alignment ?? style?.align,
      observedSourceWidthPt: span.advanceWidthPt,
      requestedScalePercent,
    },
  );

  const n = (v: number) => lib.PDFNumber.of(v).toString();
  const color = style?.colorHex ? colorFromHex(style.colorHex, lib) : null;
  const paint = color ? `${n(color.red)} ${n(color.green)} ${n(color.blue)} rg`
    : formatSourceTextFill(source.fragments[0].show.placement.fillPaint, lib);
  replaceExistingTextRowsWithLayout(document, lib, { spans: [input.span], pageIndex: input.span.pageIndex,
    currentRevisionId: input.span.revisionId, signal: input.signal, fontRef: embeddedFont.ref,
    draw: alias => ['q', paint, 'BT', '0 Tc 0 Tw 0 Ts 0 Tr',
      `${n(fit.horizontalScalingPercent)} Tz`, `${alias} ${n(fit.effectiveFontSizePt)} Tf`,
      `1 0 0 1 ${n(fit.baselineXPts)} ${n(input.span.originPt.y)} Tm`, `${embeddedFont.encodeText(input.replacementText)} Tj`, 'ET', 'Q'].join('\n') });

  return {
    pageIndex: input.span.pageIndex,
    tableId: input.cell.tableId,
    rowIndex: input.cell.rowIndex,
    columnIndex: input.cell.columnIndex,
    originalText: input.cell.text,
    replacementText: input.replacementText,
    horizontalScalingPercent: fit.horizontalScalingPercent,
    effectiveFontSizePt: fit.effectiveFontSizePt,
    alignment: fit.alignment,
    ...(fit.isOverflowing && { warning: 'The replacement extends past the selected cell’s inner width.' }),
  };
}

function colorFromHex(hex: string, lib: PdfLibNamespace) {
  const clean = hex.replace(/^#/, '');
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return lib.rgb(r, g, b);
  }
  return lib.rgb(0, 0, 0);
}
