import { OPS } from 'pdfjs-dist';
import { readNativePageTextContent } from '../../document-source/nativePageTextContent';
import { readNativePageResource } from '../../document-source/nativePageRead';
import { invertAffineMatrix, multiplyAffineMatrices } from '../../cad-geometry/matrix';
import { raceWithAbort } from '../../cancellation/operationCancellation';
import type { PdfRect } from '../../writer-v2/types';
import { isValidOcrAffineTransform, projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { loadPdfDocumentForOcrRasterizer } from '../pdfPageRasterizer';
import type { OcrAffineTransform } from '../types';
import { draftNativeScientificFormula, type NativeFormulaGlyph } from './verifiedTableNativeScientificFormula';

export interface VerifiedTableNativeSource {
  pdfBytes: Uint8Array;
  pageIndex: number;
  pixelToPdfTransform: OcrAffineTransform;
  rasterWidth: number;
  rasterHeight: number;
}

interface RawTextRun {
  str: string;
  transform?: unknown;
  width?: unknown;
  fontName?: unknown;
  dir?: unknown;
}

interface SourceRun {
  glyph: NativeFormulaGlyph;
  bounds: PdfRect;
  horizontal: boolean;
}

function hasText(value: unknown): value is RawTextRun {
  return typeof value === 'object' && value !== null && 'str' in value && typeof value.str === 'string';
}

function textRunBounds(item: RawTextRun, pdfToRaster: OcrAffineTransform, styles?: Record<string, unknown>): SourceRun | undefined {
  if (!isValidOcrAffineTransform(item.transform) || typeof item.width !== 'number'
    || !Number.isFinite(item.width) || item.width < 0) return;
  const advance = Math.hypot(item.transform[0], item.transform[1]);
  if (advance <= 0) return;
  const transformed = multiplyAffineMatrices([...item.transform], [...pdfToRaster]);
  const [a, b, c, d, x, y] = transformed;
  const fontHeight = Math.hypot(c, d);
  const style = typeof item.fontName === 'string' ? styles?.[item.fontName] : undefined;
  const ascent = style && typeof style === 'object' && 'ascent' in style ? style.ascent : undefined;
  const descent = style && typeof style === 'object' && 'descent' in style ? style.descent : undefined;
  const top = typeof ascent === 'number' && ascent > 0 && ascent <= 2 ? ascent : 1;
  const bottom = typeof descent === 'number' && descent >= -1 && descent <= 0 ? descent : -0.25;
  // Some PDFs have zero-advance text fragments. They can neither supply a
  // value nor be assumed absent from a crop. Bound them generously in ems.
  const envelope = item.width === 0
    ? { x: -1, y: bottom, width: 2 * (Array.from(item.str).length + 1), height: top - bottom }
    : { x: 0, y: bottom, width: item.width / advance, height: top - bottom };
  const bounds = projectRectWithAffineTransform(
    envelope,
    transformed,
  );
  if (![bounds.x, bounds.y, bounds.width, bounds.height, fontHeight].every(Number.isFinite) || fontHeight <= 0) return;
  const horizontal = item.width > 0 && a > 0 && d < 0 && Math.abs(b) <= Math.hypot(a, b) * .001
    && Math.abs(c) <= fontHeight * .001 && item.dir === 'ltr';
  return { glyph: { text: item.str, x, width: bounds.width, baseline: y, fontHeight }, bounds, horizontal };
}

function intersects(a: PdfRect, b: PdfRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function contains(outer: PdfRect, inner: PdfRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

function touchesFromAnotherRow(run: SourceRun, cell: PdfRect): boolean {
  const bottom = cell.y + cell.height;
  const baselineOutside = run.glyph.baseline < cell.y || run.glyph.baseline >= bottom;
  const overlap = Math.min(bottom, run.bounds.y + run.bounds.height) - Math.max(cell.y, run.bounds.y);
  // A neighboring row can brush a cell with its nominal font envelope
  // even though its baseline and almost all of its run are outside.
  return run.horizontal && baselineOutside && overlap <= run.glyph.fontHeight * .20;
}

export function draftFromNativeTableCell(
  items: unknown[],
  cell: PdfRect,
  pdfToRaster: OcrAffineTransform,
  styles?: Record<string, unknown>,
): string | undefined {
  const glyphs: NativeFormulaGlyph[] = [];
  for (const item of items) {
    if (!hasText(item) || !item.str.trim()) continue;
    const run = textRunBounds(item, pdfToRaster, styles);
    if (!run) return;
    if (!intersects(run.bounds, cell) || touchesFromAnotherRow(run, cell)) continue;
    if (!run.horizontal || !contains(cell, run.bounds)) return;
    glyphs.push(run.glyph);
  }
  return draftNativeScientificFormula(glyphs);
}

/** Text extraction still sees clipped or hidden text, so only draft when paint is unambiguous. */
function hasVisibleNativeText(operators: { fnArray: number[]; argsArray?: unknown[] }): boolean {
  if (!operators.argsArray || operators.argsArray.length !== operators.fnArray.length) return false;
  let hasText = false;
  for (const [index, op] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (op === OPS.showText || op === OPS.showSpacedText) hasText = true;
    if (op === OPS.clip || op === OPS.eoClip || op === OPS.paintFormXObjectBegin || op === OPS.beginGroup) return false;
    if (op === OPS.setTextRenderingMode && (!Array.isArray(args) || ![0, 1, 2].includes(args[0]))) return false;
    if (op === OPS.beginMarkedContentProps && Array.isArray(args) && args[0] === 'OC') return false;
    if (op === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      if (args[0].some((entry: unknown) => Array.isArray(entry)
        && (entry[0] === 'SMask' || ((entry[0] === 'ca' || entry[0] === 'CA') && entry[1] !== 1)))) return false;
    }
  }
  return hasText;
}

export async function readNativeTableFormula(
  source: VerifiedTableNativeSource,
  cellPixels: PdfRect,
  signal: AbortSignal,
): Promise<string | undefined> {
  signal.throwIfAborted();
  if (!isValidOcrAffineTransform(source.pixelToPdfTransform)
    || ![cellPixels.x, cellPixels.y, cellPixels.width, cellPixels.height].every(Number.isFinite)
    || cellPixels.width <= 0 || cellPixels.height <= 0
    || !contains({ x: 0, y: 0, width: source.rasterWidth, height: source.rasterHeight }, cellPixels)) return;
  const pdfToRaster = invertAffineMatrix([...source.pixelToPdfTransform]);
  if (!isValidOcrAffineTransform(pdfToRaster)) return;
  const opening = loadPdfDocumentForOcrRasterizer(source.pdfBytes);
  const pdf = await raceWithAbort(opening, signal, 'open selected formula source', () => {
    void opening.then(late => late.destroy?.()).catch(() => undefined);
  });
  try {
    const page = await raceWithAbort(pdf.getPage(source.pageIndex + 1), signal, 'read formula source page');
    if (!page.getTextContent || !page.getOperatorList) return;
    const [text, operators] = await raceWithAbort(Promise.all([
      readNativePageTextContent(page, 'raw', () => page.getTextContent!({ disableNormalization: true }), signal, 'read native formula text'),
      readNativePageResource(page, 'operators:default', () => page.getOperatorList!(), signal),
    ]), signal, 'read formula source evidence');
    return hasVisibleNativeText(operators)
      ? draftFromNativeTableCell(text.items, cellPixels, pdfToRaster, text.styles)
      : undefined;
  } finally {
    await pdf.destroy?.().catch(() => undefined);
  }
}
