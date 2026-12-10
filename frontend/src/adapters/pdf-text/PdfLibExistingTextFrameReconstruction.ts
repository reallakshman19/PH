/**
 * PDF-lib Existing Text Frame Reconstruction Adapter.
 * Live selections use source-backed Move and Resize without painting over artwork.
 * Legacy replay still accepts historical frame-only intents.
 */

import type {
  MoveTextFrameIntent,
  ResizeTextFrameIntent,
  MoveTextFrameResult,
  ResizeTextFrameResult,
} from '@/core/existing-text/frameManipulationTypes';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { calculateFrameResizeReflow, sourceTextLayoutBasis } from '@/core/existing-text/frameGeometry';
import { resolveScopedFormFrame, scopedFrameContains, writeScopedFormFrame } from './scopedFormFrameLayout';
import { extractPdfFontFromPage, extractResourceFonts } from './PdfLibFontExtractor';
import { resolveBestMatchingStandard14Font } from './PdfLibExistingTextFont';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { applyNativeExistingTextMoveToDocument, replaceExistingTextRowsWithLayout } from './PdfLibExistingTextReplacement';
import { applyNativeGlyphMutationToDocument } from './PdfLibNativeGlyphMutation';
import { embedExistingTextLayoutFont, formatSourceTextFill } from './PdfLibExistingTextLayoutFont';

import { resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';

type PdfLibNs = Awaited<ReturnType<typeof pdfLib>>;
type PDFDocumentT = import('pdf-lib').PDFDocument;

function parseHexColor(hex: string, lib: PdfLibNs): import('pdf-lib').RGB {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) {
    return lib.rgb(0, 0, 0);
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return lib.rgb(
    Number.isFinite(r) ? r : 0,
    Number.isFinite(g) ? g : 0,
    Number.isFinite(b) ? b : 0,
  );
}

function resolveStandardFontName(
  baseName?: string,
  isBold?: boolean,
  isItalic?: boolean,
): string {
  const base = baseName ?? 'Helvetica';
  if (isBold && isItalic) {
    return base.includes('Times')
      ? 'Times-BoldItalic'
      : base.includes('Courier')
        ? 'Courier-BoldOblique'
        : 'Helvetica-BoldOblique';
  }
  if (isBold) {
    return base.includes('Times')
      ? 'Times-Bold'
      : base.includes('Courier')
        ? 'Courier-Bold'
        : 'Helvetica-Bold';
  }
  if (isItalic) {
    return base.includes('Times')
      ? 'Times-Italic'
      : base.includes('Courier')
        ? 'Courier-Oblique'
        : 'Helvetica-Oblique';
  }
  return base.includes('Times')
    ? 'Times-Roman'
    : base.includes('Courier')
      ? 'Courier'
      : 'Helvetica';
}

/**
 * Moves an existing text frame to new target coordinates in a PDF document.
 */
export async function applyMoveTextFrameToDocument(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: {
    currentRevisionId: string;
    pageIndex: number;
    intent: MoveTextFrameIntent;
    signal?: AbortSignal;
  },
): Promise<MoveTextFrameResult> {
  const frame = input.intent.frame;
  const { targetPosition, sourceSpan } = input.intent;
  const newBounds = { ...frame.bounds, ...targetPosition };
  if (sourceSpan) {
    if (sourceSpan.revisionId !== input.currentRevisionId ||
        sourceSpan.revisionId !== input.intent.sourceRevisionId ||
        sourceSpan.pageIndex !== input.pageIndex || sourceSpan.pageId !== input.intent.pageId ||
        frame.spanIds.length !== 1 || frame.spanIds[0] !== sourceSpan.id || frame.text !== sourceSpan.text) {
      throw new Error('The selected text no longer matches this page or revision.');
    }
    if (sourceSpan.nativeSource?.formPath) {
      const moved=applyNativeGlyphMutationToDocument(document,lib,{
        currentRevisionId:input.currentRevisionId,span:sourceSpan,range:{start:0,end:sourceSpan.text.length},
        edit:{kind:'move',dxPage:targetPosition.x-frame.bounds.x,dyPage:targetPosition.y-frame.bounds.y},signal:input.signal,
      });
      return {mutatedBytes:new Uint8Array(),newBounds,warnings:moved.warnings};
    }
    applyNativeExistingTextMoveToDocument(document, lib, {
      span: sourceSpan,
      dx: targetPosition.x - frame.bounds.x,
      dy: targetPosition.y - frame.bounds.y,
      signal: input.signal,
    });
    return { mutatedBytes: new Uint8Array(), newBounds };
  }

  // Historical frame intents explicitly carried the text to redraw.
  const page = document.getPage(input.pageIndex);
  const orig = frame.originalBounds ?? frame.bounds;
  const fontSizePt = frame.styleOverride?.fontSizePt ?? frame.fontSizePt ?? 12;
  const leadingPt = frame.leadingPt ?? Math.round(fontSizePt * 1.3);

  // 1. Inpaint source region to clear original text
  const bgColor = input.intent.backgroundColorHex
    ? parseHexColor(input.intent.backgroundColorHex, lib)
    : lib.rgb(1, 1, 1);

  page.drawRectangle({
    x: orig.x - 2,
    y: orig.y - 3,
    width: orig.width + 4,
    height: orig.height + 5,
    color: bgColor,
    borderWidth: 0,
    opacity: 1,
  });

  // 2. Embed standard font
  const fontName = resolveStandardFontName(
    frame.fontName,
    frame.styleOverride?.bold,
    frame.styleOverride?.italic,
  );
  const font = await embedExistingTextLayoutFont(document, lib, fontName, frame.text, frame.styleOverride?.fontFamily);

  const textColor = frame.styleOverride?.colorHex
    ? parseHexColor(frame.styleOverride.colorHex, lib)
    : lib.rgb(0, 0, 0);

  // 3. Render lines at target position
  const targetX = input.intent.targetPosition.x;
  const targetY = input.intent.targetPosition.y;
  const lines = frame.text.split(/\r?\n/);
  const topBaselineY = targetY + frame.bounds.height - fontSizePt;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineY = topBaselineY - i * leadingPt;
    let lineX = targetX;

    if (frame.align === 'center') {
      const lineWidth = font.widthOfTextAtSize(line, fontSizePt);
      lineX = targetX + Math.max(0, (frame.bounds.width - lineWidth) / 2);
    } else if (frame.align === 'right') {
      const lineWidth = font.widthOfTextAtSize(line, fontSizePt);
      lineX = targetX + Math.max(0, frame.bounds.width - lineWidth);
    }

    page.drawText(line, {
      x: lineX,
      y: lineY,
      size: fontSizePt,
      font,
      color: textColor,
    });
  }

  return {
    mutatedBytes: new Uint8Array(),
    newBounds,
  };
}

/**
 * Resizes an existing text frame and dynamically re-wraps text lines.
 */
export async function applyResizeTextFrameToDocument(
  document: PDFDocumentT,
  lib: PdfLibNs,
  input: {
    currentRevisionId: string;
    pageIndex: number;
    intent: ResizeTextFrameIntent;
    signal?: AbortSignal;
  },
): Promise<ResizeTextFrameResult> {
  throwIfAborted(input.signal, 'resize existing PDF text');
  const page = document.getPage(input.pageIndex);
  const frame = input.intent.frame;
  const orig = frame.originalBounds ?? frame.bounds;
  const sources = frame.sourceSpans;
  const fontSizePt = frame.styleOverride?.fontSizePt ?? frame.fontSizePt ?? 12;
  const leadingPt = frame.leadingPt ?? Math.round(fontSizePt * 1.3);

  if (sources?.length) {
    if (input.intent.sourceRevisionId !== input.currentRevisionId || frame.revisionId !== input.currentRevisionId ||
        frame.pageId !== input.intent.pageId || frame.pageIndex !== input.pageIndex ||
        !Number.isFinite(input.intent.newWidthPt) || input.intent.newWidthPt <= 0 ||
        sources.length !== frame.spanIds.length || new Set(frame.spanIds).size !== sources.length ||
        sources.some((span, index) => span.id !== frame.spanIds[index] ||
          span.pageId !== frame.pageId || span.pageIndex !== frame.pageIndex ||
          span.revisionId !== frame.revisionId || span.direction === 'ttb')) {
      throw new Error('The selected frame no longer matches its source text.');
    }
    const scoped = sources.some(span => span.nativeSource?.formPath)
      ? resolveScopedFormFrame(document, lib, sources, input.pageIndex, input.signal) : undefined;
    if (scoped && frame.text !== sources.map(span => span.text).join(' '))
      throw new Error('The selected Form frame text changed.');
    const show = scoped ? scoped.selected[0] : (() => {
      const content = readExistingTextPageContentStreamsFromDocument(document, input.pageIndex, lib, input.signal);
      const source = resolveIndependentTextRow(content, sources[0]);
      if ('reason' in source) throw new Error(source.reason);
      return source.fragments[0].show;
    })();
    if (!show.placement) throw new Error('The selected frame has no source text placement.');
    const basis = sourceTextLayoutBasis(show.renderMatrix);
    if (!basis || sources.some(span => {
      const other = sourceTextLayoutBasis(span.transform);
      return !other || other.matrix.some((value, index) => Math.abs(value - basis.matrix[index]) > 0.01);
    })) throw new Error('The selected rows do not share one editable text direction and scale.');

    const realFontSize = frame.styleOverride?.fontSizePt ?? basis.sourceFontSizePt;
    const fontMetadata = scoped ? extractResourceFonts(scoped.scope.resources, lib).get(show.provenance.fontResourceName)
      : extractPdfFontFromPage(page, show.provenance.fontResourceName, lib);
    const face = resolveBestMatchingStandard14Font(fontMetadata, frame.fontName);
    const font = await embedExistingTextLayoutFont(document, lib, resolveStandardFontName(face,
      frame.styleOverride?.bold ?? face.includes('Bold'), frame.styleOverride?.italic ?? /Italic|Oblique/.test(face)),
      frame.text, frame.styleOverride?.fontFamily);
    const measure = (text: string, size: number) => font.widthOfTextAtSize(text, size) * basis.widthScale;
    const reflow = calculateFrameResizeReflow({ ...frame, fontSizePt: realFontSize }, input.intent.newWidthPt, { measureWidth: measure });
    const n = (v: number) => lib.PDFNumber.of(v).toString();
    const color = frame.styleOverride?.colorHex ? parseHexColor(frame.styleOverride.colorHex, lib) : null;
    const paint = color ? `${n(color.red)} ${n(color.green)} ${n(color.blue)} rg`
      : formatSourceTextFill(show.placement.fillPaint, lib);
    const baselines = reflow.lines.map((line, i) => {
      const width = measure(line, realFontSize);
      const offset = frame.align === 'center' ? Math.max(0, (reflow.newWidthPt - width) / 2)
        : frame.align === 'right' ? Math.max(0, reflow.newWidthPt - width) : 0;
      return { line, x: basis.origin.x + offset * basis.baseline.x - i * leadingPt * basis.up.x,
        y: basis.origin.y + offset * basis.baseline.y - i * leadingPt * basis.up.y };
    });
    const crop = page.getCropBox(), media = page.getMediaBox();
    const visible = (x: number, y: number) => x >= Math.max(crop.x, media.x) && y >= Math.max(crop.y, media.y) &&
      x <= Math.min(crop.x + crop.width, media.x + media.width) && y <= Math.min(crop.y + crop.height, media.y + media.height);
    if (baselines.some(({ line, x, y }) => {
      const width = measure(line, realFontSize);
      const endX = x + basis.baseline.x * width, endY = y + basis.baseline.y * width;
      return !visible(x, y) || !visible(endX, endY)
        || Boolean(scoped && (!scopedFrameContains(scoped, x, y) || !scopedFrameContains(scoped, endX, endY)));
    })) throw new Error('The resized text would extend outside the visible PDF page or source Form. Its original was kept.');
    const lines = baselines.map(({ line, x, y }) =>
      `${basis.matrix.map(n).join(' ')} ${n(x)} ${n(y)} Tm\n${font.encodeText(line)} Tj`);
    const draw = (alias: import('pdf-lib').PDFName) =>
      ['q', paint, 'BT', '0 Tc 0 Tw 100 Tz 0 Ts 0 Tr', `${alias} ${n(realFontSize)} Tf`, ...lines, 'ET', 'Q'].join('\n');
    if (scoped) writeScopedFormFrame(document, lib, scoped, input.pageIndex, font.ref, draw, input.signal);
    else replaceExistingTextRowsWithLayout(document, lib, { spans: sources, currentRevisionId: input.currentRevisionId,
      pageIndex: input.pageIndex, fontRef: font.ref, signal: input.signal, draw });
    return { mutatedBytes: new Uint8Array(), newBounds: {
      x: Math.min(orig.x, ...baselines.map(line => line.x)),
      y: Math.min(orig.y, ...baselines.map(line => line.y)),
      width: reflow.newWidthPt, height: reflow.newHeightPt,
    }, lines: reflow.lines };
  }

  // Historical checkpoint adapter only (live commands require source spans).
  // 1. Inpaint source region
  const bgColor = input.intent.backgroundColorHex
    ? parseHexColor(input.intent.backgroundColorHex, lib)
    : lib.rgb(1, 1, 1);

  page.drawRectangle({
    x: orig.x - 2,
    y: orig.y - 3,
    width: orig.width + 4,
    height: orig.height + 5,
    color: bgColor,
    borderWidth: 0,
    opacity: 1,
  });

  // 2. Embed standard font
  const fontName = resolveStandardFontName(
    frame.fontName,
    frame.styleOverride?.bold,
    frame.styleOverride?.italic,
  );
  const font = await embedExistingTextLayoutFont(document, lib, fontName, frame.text, frame.styleOverride?.fontFamily);

  const textColor = frame.styleOverride?.colorHex
    ? parseHexColor(frame.styleOverride.colorHex, lib)
    : lib.rgb(0, 0, 0);

  // 3. Re-wrap lines according to new width
  const reflow = calculateFrameResizeReflow(frame, input.intent.newWidthPt, {
    measureWidth: (str, size) => font.widthOfTextAtSize(str, size),
  });

  const lines = reflow.lines;
  const startX = frame.bounds.x;
  const startY = frame.bounds.y;
  const topBaselineY = startY + reflow.newHeightPt - fontSizePt;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineY = topBaselineY - i * leadingPt;
    let lineX = startX;

    if (frame.align === 'center') {
      const lineWidth = font.widthOfTextAtSize(line, fontSizePt);
      lineX = startX + Math.max(0, (reflow.newWidthPt - lineWidth) / 2);
    } else if (frame.align === 'right') {
      const lineWidth = font.widthOfTextAtSize(line, fontSizePt);
      lineX = startX + Math.max(0, reflow.newWidthPt - lineWidth);
    }

    page.drawText(line, {
      x: lineX,
      y: lineY,
      size: fontSizePt,
      font,
      color: textColor,
    });
  }

  const newBounds = {
    x: startX,
    y: startY,
    width: reflow.newWidthPt,
    height: reflow.newHeightPt,
  };

  return {
    mutatedBytes: new Uint8Array(),
    newBounds,
    lines,
  };
}

export async function applyMoveTextFrameInBytes(input: {
  pdfBytes: Uint8Array;
  currentRevisionId: string;
  pageIndex: number;
  intent: MoveTextFrameIntent;
}): Promise<{
  modifiedBytes: Uint8Array;
  result: MoveTextFrameResult;
}> {
  const lib = await pdfLib();
  const document = await lib.PDFDocument.load(input.pdfBytes);

  const result = await applyMoveTextFrameToDocument(document, lib, input);
  const modifiedBytes = await document.save();
  result.mutatedBytes = modifiedBytes;

  return {
    modifiedBytes,
    result,
  };
}

export async function applyResizeTextFrameInBytes(input: {
  pdfBytes: Uint8Array;
  currentRevisionId: string;
  pageIndex: number;
  intent: ResizeTextFrameIntent;
}): Promise<{
  modifiedBytes: Uint8Array;
  result: ResizeTextFrameResult;
}> {
  const lib = await pdfLib();
  const document = await lib.PDFDocument.load(input.pdfBytes);

  const result = await applyResizeTextFrameToDocument(document, lib, input);
  const modifiedBytes = await document.save();
  result.mutatedBytes = modifiedBytes;

  return {
    modifiedBytes,
    result,
  };
}
