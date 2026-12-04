import {
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import type {
  ExistingTextTableCellMutationInput,
  ExistingTextTableCellMutationResult,
} from '@/core/existing-text/tableCellTypes';
import { sourceTextLayoutBasis, textBaselineInterval } from '@/core/existing-text/frameGeometry';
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
  if (span.direction === 'ttb' || cell.spanIds.length !== 1) {
    throw new Error('This cell contains more than one source or uses vertical writing. Edit individual text spans so neighboring text remains untouched.');
  }
  const requestedScalePercent = input.horizontalScalingPercent ?? input.styleOverride?.horizontalScalePercent;
  if (requestedScalePercent !== undefined &&
      (!Number.isFinite(requestedScalePercent) || requestedScalePercent < 25 || requestedScalePercent > 250)) {
    throw new Error('Horizontal scaling must be between 25% and 250%.');
  }

  const page = document.getPage(input.span.pageIndex);
  const source = resolveIndependentTextRow(readExistingTextPageContentStreamsFromDocument(document,input.span.pageIndex,lib,input.signal), input.span);
  if ('reason' in source) throw new Error(source.reason);
  const show = source.fragments[0].show;
  const fontResourceName = show.provenance.fontResourceName;
  const basis = sourceTextLayoutBasis(show.renderMatrix);
  if (!basis) throw new Error('This cell does not have a usable source baseline.');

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

  const measureWidthFn = (txt: string, size: number) => embeddedFont.widthOfTextAtSize(txt, size) * basis.widthScale;
  const baseFontSize = style?.fontSizePt ?? basis.sourceFontSizePt;
  const horizontal = Math.abs(basis.baseline.y) < 1e-8 && basis.baseline.x > 0;
  const intervals = [0, -0.25 * baseFontSize, 0.8 * baseFontSize].map(height =>
    textBaselineInterval({
      x: basis.origin.x + basis.up.x * height,
      y: basis.origin.y + basis.up.y * height,
    }, basis.baseline, cell.bounds));
  let fitCell = cell;
  if (!horizontal) {
    if (intervals.some(interval => !interval)) throw new Error('The rotated cell has no visible room along its text baseline.');
    const start = Math.max(...intervals.map(interval => interval!.start));
    const end = Math.min(...intervals.map(interval => interval!.end));
    if (end - start < 10) throw new Error('The rotated cell has no visible room along its text baseline.');
    fitCell = { ...cell, bounds: { ...cell.bounds, x: start, width: end - start } };
  }

  const fit = computeTableCellFit(
    fitCell,
    input.replacementText,
    measureWidthFn,
    baseFontSize,
    {
      preferredAlignment: input.alignment ?? style?.align,
      observedSourceWidthPt: span.advanceWidthPt,
      requestedScalePercent,
    },
  );

  const offset = horizontal ? fit.baselineXPts - basis.origin.x : fit.baselineXPts;
  const x = basis.origin.x + offset * basis.baseline.x;
  const y = basis.origin.y + offset * basis.baseline.y;
  const n = (v: number) => lib.PDFNumber.of(v).toString();
  const color = style?.colorHex ? colorFromHex(style.colorHex, lib) : null;
  const paint = color ? `${n(color.red)} ${n(color.green)} ${n(color.blue)} rg`
    : formatSourceTextFill(show.placement.fillPaint, lib);
  replaceExistingTextRowsWithLayout(document, lib, { spans: [input.span], pageIndex: input.span.pageIndex,
    currentRevisionId: input.span.revisionId, signal: input.signal, fontRef: embeddedFont.ref,
    draw: alias => ['q', paint, 'BT', '0 Tc 0 Tw 0 Ts 0 Tr',
      `${n(fit.horizontalScalingPercent)} Tz`, `${alias} ${n(fit.effectiveFontSizePt)} Tf`,
      `${basis.matrix.map(n).join(' ')} ${n(x)} ${n(y)} Tm`, `${embeddedFont.encodeText(input.replacementText)} Tj`, 'ET', 'Q'].join('\n') });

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
