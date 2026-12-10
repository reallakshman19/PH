import type { PdfRect } from '../writer-v2/types';
import type {
  OcrAffineTransform,
  OcrAnyBlock,
  OcrLine,
  OcrPageResult,
  OcrWord,
} from './types';
import { cloneOcrAffineTransform } from './ocrViewportGeometry';
import { normalizeOcrText } from './types';

export interface OcrPdfSessionLike {
  documentKey: string | null;
  fileName?: string | null;
  originalBytes?: Uint8Array | null;
  workingBytes?: Uint8Array | null;
  pageCount: number;
  selectedPages: number[];
}

export type OcrPdfBytesSourceKind =
  | 'working'
  | 'original'
  | 'none';

export interface OcrPdfSourceBridgeOptions {
  preferWorkingCopy?: boolean;
  fallbackToOriginal?: boolean;
}

export interface OcrPdfSource {
  documentFingerprint: string | null;
  fileName: string | null;
  pdfBytes: Uint8Array | null;
  bytesSource: OcrPdfBytesSourceKind;
  pageCount: number;

  /**
   * 1-based session page numbers.
   */
  selectedPageNumbers: number[];

  /**
   * 0-based OCR/PDF.js page indexes.
   */
  selectedPageIndexes: number[];

  hasPdfBytes: boolean;
  diagnostics: OcrPdfSourceDiagnostic[];
}

export interface OcrPdfSourceDiagnostic {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_PDF_SOURCE_READY'
    | 'OCR_PDF_SOURCE_MISSING_DOCUMENT'
    | 'OCR_PDF_SOURCE_MISSING_BYTES'
    | 'OCR_PDF_SOURCE_WORKING_BYTES_USED'
    | 'OCR_PDF_SOURCE_ORIGINAL_BYTES_USED'
    | 'OCR_PDF_SOURCE_SELECTED_PAGES_NORMALIZED'
    | 'OCR_PDF_SOURCE_SELECTED_PAGES_EMPTY'
    | 'OCR_PDF_SOURCE_PAGE_OUT_OF_RANGE';
  message: string;
}

export interface OcrPdfSourceSummary {
  hasDocument: boolean;
  hasPdfBytes: boolean;
  documentFingerprint: string | null;
  fileName: string | null;
  bytesSource: OcrPdfBytesSourceKind;
  pageCount: number;
  selectedPageCount: number;
}

export function getOcrPdfSourceFromSessionState(
  session: OcrPdfSessionLike,
  options: OcrPdfSourceBridgeOptions = {},
): OcrPdfSource {
  const diagnostics: OcrPdfSourceDiagnostic[] = [];
  const documentFingerprint = session.documentKey ?? null;
  const pageCount = Math.max(0, session.pageCount || 0);

  if (!documentFingerprint) {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PDF_SOURCE_MISSING_DOCUMENT',
      message: 'No active PDF document is loaded for OCR.',
    });
  }

  const bytesResult = resolveOcrPdfBytesFromSession(session, options);

  diagnostics.push(...bytesResult.diagnostics);

  const selectedPageNumbers = normalizeSessionSelectedPageNumbers(
    session.selectedPages,
    pageCount,
  );

  const rejectedPageCount = session.selectedPages.filter(
    (pageNumber) => !Number.isInteger(pageNumber)
      || pageNumber < 1
      || pageNumber > Math.max(1, pageCount),
  ).length;

  if (rejectedPageCount > 0) {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PDF_SOURCE_PAGE_OUT_OF_RANGE',
      message: `${rejectedPageCount} selected page number(s) were outside the active document range and skipped.`,
    });
  }

  if (selectedPageNumbers.length === 0) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PDF_SOURCE_SELECTED_PAGES_EMPTY',
      message: 'No explicit OCR pages selected; OCR will use the full active document range.',
    });
  } else if (
    selectedPageNumbers.length !== session.selectedPages.length
    || selectedPageNumbers.some((pageNumber, index) => pageNumber !== session.selectedPages[index])
  ) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PDF_SOURCE_SELECTED_PAGES_NORMALIZED',
      message: 'Selected PDF pages were normalized before OCR.',
    });
  }

  if (documentFingerprint && bytesResult.bytes) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PDF_SOURCE_READY',
      message: `OCR PDF source ready from ${bytesResult.source} PDF bytes.`,
    });
  }

  return {
    documentFingerprint,
    fileName: session.fileName ?? null,
    pdfBytes: bytesResult.bytes,
    bytesSource: bytesResult.source,
    pageCount,
    selectedPageNumbers,
    selectedPageIndexes: sessionPageNumbersToOcrPageIndexes(
      selectedPageNumbers,
      pageCount,
    ),
    hasPdfBytes: Boolean(bytesResult.bytes),
    diagnostics,
  };
}

export function resolveOcrPdfBytesFromSession(
  session: OcrPdfSessionLike,
  options: OcrPdfSourceBridgeOptions = {},
): {
  bytes: Uint8Array | null;
  source: OcrPdfBytesSourceKind;
  diagnostics: OcrPdfSourceDiagnostic[];
} {
  const preferWorkingCopy = options.preferWorkingCopy ?? true;
  const fallbackToOriginal = options.fallbackToOriginal ?? true;
  const diagnostics: OcrPdfSourceDiagnostic[] = [];

  if (preferWorkingCopy && hasBytes(session.workingBytes)) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PDF_SOURCE_WORKING_BYTES_USED',
      message: 'OCR will use the current working PDF bytes.',
    });

    return {
      bytes: cloneBytes(session.workingBytes),
      source: 'working',
      diagnostics,
    };
  }

  if (fallbackToOriginal && hasBytes(session.originalBytes)) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PDF_SOURCE_ORIGINAL_BYTES_USED',
      message: 'OCR will use the original PDF bytes.',
    });

    return {
      bytes: cloneBytes(session.originalBytes),
      source: 'original',
      diagnostics,
    };
  }

  diagnostics.push({
    level: 'warning',
    code: 'OCR_PDF_SOURCE_MISSING_BYTES',
    message: 'No PDF bytes are available for OCR rasterization.',
  });

  return {
    bytes: null,
    source: 'none',
    diagnostics,
  };
}

export function sessionPageNumbersToOcrPageIndexes(
  pageNumbers: number[],
  pageCount: number,
): number[] {
  return normalizeSessionSelectedPageNumbers(pageNumbers, pageCount).map(
    (pageNumber) => pageNumber - 1,
  );
}

export function ocrPageIndexesToSessionPageNumbers(
  pageIndexes: number[],
  pageCount: number,
): number[] {
  return [...new Set(
    pageIndexes
      .filter((pageIndex) =>
        Number.isInteger(pageIndex)
        && pageIndex >= 0
        && pageIndex < Math.max(1, pageCount),
      )
      .map((pageIndex) => pageIndex + 1),
  )].sort((a, b) => a - b);
}

export function normalizeSessionSelectedPageNumbers(
  pageNumbers: number[],
  pageCount: number,
): number[] {
  const maxPage = Math.max(1, pageCount);

  return [...new Set(
    pageNumbers.filter((pageNumber) =>
      Number.isInteger(pageNumber)
      && pageNumber >= 1
      && pageNumber <= maxPage,
    ),
  )].sort((a, b) => a - b);
}

export function createOcrPdfSourceSummary(
  source: OcrPdfSource,
): OcrPdfSourceSummary {
  return {
    hasDocument: Boolean(source.documentFingerprint),
    hasPdfBytes: source.hasPdfBytes,
    documentFingerprint: source.documentFingerprint,
    fileName: source.fileName,
    bytesSource: source.bytesSource,
    pageCount: source.pageCount,
    selectedPageCount: source.selectedPageNumbers.length,
  };
}

export function getOcrPageIndexesForPanel(input: {
  selectedPageIndexes: number[];
  pageCount: number;
}): number[] {
  if (input.selectedPageIndexes.length > 0) {
    return input.selectedPageIndexes;
  }

  return Array.from(
    { length: Math.max(1, input.pageCount) },
    (_, pageIndex) => pageIndex,
  );
}

function hasBytes(
  bytes: Uint8Array | null | undefined,
): bytes is Uint8Array {
  return Boolean(bytes && bytes.byteLength > 0);
}

function cloneBytes(
  bytes: Uint8Array | null | undefined,
): Uint8Array | null {
  if (!hasBytes(bytes)) {
    return null;
  }

  return new Uint8Array(bytes);
}

export interface PdfNativeTextItem {
  str?: string;
  fontName?: string;
  transform?: number[];
  width?: number;
  height?: number;
}

export function convertTextContentToOcrPageResult(input: {
  pageIndex: number;
  width: number;
  height: number;
  viewportTransform?: OcrAffineTransform;
  geometryProvenance?: 'pdf-user-space-v2';
  items: PdfNativeTextItem[];
}): OcrPageResult {
  const viewportTransform = cloneOcrAffineTransform(input.viewportTransform);
  const geometryProvenance =
    input.geometryProvenance ?? (viewportTransform ? 'pdf-user-space-v2' : undefined);
  const words: OcrWord[] = [];
  const lines: OcrLine[] = [];
  const blocks: OcrAnyBlock[] = [];
  let wordIdx = 0;
  let lineIdx = 0;

  const projectPoint = (px: number, py: number): { dx: number; dy: number } => {
    if (!viewportTransform) {
      return { dx: px, dy: -py };
    }
    const [a, b, c, d, e, f] = viewportTransform;
    return {
      dx: a * px + c * py + e,
      dy: b * px + d * py + f,
    };
  };

  const lineGroups: Array<{
    displayY: number;
    items: Array<{
      str: string;
      x: number;
      y: number;
      width: number;
      height: number;
      displayX: number;
      direction: readonly [number, number, number, number];
    }>;
  }> = [];

  for (const item of input.items) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str.trim();
    if (!str) continue;

    const x = Array.isArray(item.transform) && Number.isFinite(item.transform[4]) ? item.transform[4] : 0;
    const y = Array.isArray(item.transform) && Number.isFinite(item.transform[5]) ? item.transform[5] : 0;
    const width = Number.isFinite(item.width) && (item.width ?? 0) > 0 ? item.width! : Math.max(10, str.length * 7);
    const [a = 1, b = 0, c = 0, d = 1] = item.transform ?? [];
    const xLength = Math.hypot(a, b);
    const yLength = Math.hypot(c, d);
    const direction = Number.isFinite(xLength * yLength) && xLength > 0 && yLength > 0
      ? [a / xLength, b / xLength, c / yLength, d / yLength] as const
      : [1, 0, 0, 1] as const;
    const height = Array.isArray(item.transform) && Number.isFinite(yLength) && yLength > 0
      ? yLength
      : (Number.isFinite(item.height) && (item.height ?? 0) > 0 ? item.height! : 12);
    const { dx, dy } = projectPoint(x, y);
    const existingGroup = lineGroups.find((g) => Math.abs(g.displayY - dy) <= 4);
    if (existingGroup) {
      existingGroup.items.push({ str, x, y, width, height, displayX: dx, direction });
    } else {
      lineGroups.push({ displayY: dy, items: [{ str, x, y, width, height, displayX: dx, direction }] });
    }
  }

  // Sort visual lines top-to-bottom in projected display coordinates (or -Y fallback).
  lineGroups.sort((a, b) => a.displayY - b.displayY);

  for (const group of lineGroups) {
    group.items.sort((a, b) => a.displayX - b.displayX);

    const lineWordIds: string[] = [];
    const lineWords: OcrWord[] = [];
    const lineId = `native-line-${input.pageIndex}-${++lineIdx}`;
    const blockId = `native-block-${input.pageIndex}-1`;

    for (const item of group.items) {
      const parts = item.str.split(/\s+/).filter(Boolean);
      const partWidth = item.width / Math.max(1, parts.length);

      for (let p = 0; p < parts.length; p++) {
        const wordText = parts[p];
        const [ux, uy, vx, vy] = item.direction;
        const startX = item.x + ux * p * partWidth;
        const startY = item.y + uy * p * partWidth;
        const endX = startX + ux * Math.max(2, partWidth);
        const endY = startY + uy * Math.max(2, partWidth);
        const xs = [startX, endX, startX + vx * item.height, endX + vx * item.height];
        const ys = [startY, endY, startY + vy * item.height, endY + vy * item.height];
        const wordBbox: PdfRect = {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
        const wordId = `native-word-${input.pageIndex}-${++wordIdx}`;
        const word: OcrWord = {
          id: wordId,
          pageIndex: input.pageIndex,
          text: wordText,
          source: 'native-pdf',
          normalizedText: normalizeOcrText(wordText),
          confidence: 1.0,
          bbox: wordBbox,
          lineId,
          blockId,
        };
        words.push(word);
        lineWords.push(word);
        lineWordIds.push(wordId);
      }
    }

    if (lineWords.length > 0) {
      const minX = Math.min(...lineWords.map((w) => w.bbox.x));
      const maxX = Math.max(...lineWords.map((w) => w.bbox.x + w.bbox.width));
      const minY = Math.min(...lineWords.map((w) => w.bbox.y));
      const maxY = Math.max(...lineWords.map((w) => w.bbox.y + w.bbox.height));

      lines.push({
        id: lineId,
        pageIndex: input.pageIndex,
        text: lineWords.map((w) => w.text).join(' '),
        source: 'native-pdf',
        confidence: 1.0,
        bbox: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        wordIds: lineWordIds,
        blockId,
      });
    }
  }

  if (lines.length > 0) {
    const minX = Math.min(...lines.map((l) => l.bbox.x));
    const maxX = Math.max(...lines.map((l) => l.bbox.x + l.bbox.width));
    const minY = Math.min(...lines.map((l) => l.bbox.y));
    const maxY = Math.max(...lines.map((l) => l.bbox.y + l.bbox.height));
    const rect = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };

    blocks.push({
      id: `native-block-${input.pageIndex}-1`,
      pageIndex: input.pageIndex,
      type: 'paragraph',
      text: lines.map((l) => l.text).join('\n'),
      confidence: 1.0,
      bbox: rect,
      rect,
      lineIds: lines.map((l) => l.id),
      wordIds: words.map((w) => w.id),
    });
  }

  return {
    pageIndex: input.pageIndex,
    pageNumber: input.pageIndex + 1,
    status: words.length > 0 ? 'success' : 'skipped',
    ...(geometryProvenance ? { geometryProvenance } : {}),
    ...(viewportTransform ? { viewportTransform } : {}),
    pageType: 'bornDigital',
    orientationDeg: 0,
    languageHints: ['eng'],
    width: input.width,
    height: input.height,
    words,
    lines,
    blocks,
    diagnostics: [],
  };
}
