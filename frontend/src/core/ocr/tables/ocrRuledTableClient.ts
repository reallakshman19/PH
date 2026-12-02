import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import type { OcrLine, OcrPageResult, OcrTableBlock, PdfRect } from '../types';
import { OCR_RULED_TABLE_REVIEW_SOURCE } from './ocrRuledTableEvidence';

const MATH_INK = /[=∫√∑≤≥≠∝]/u;

function containsLine(rect: PdfRect, line: OcrLine): boolean {
  const x = line.bbox.x + line.bbox.width / 2;
  const y = line.bbox.y + line.bbox.height / 2;
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

export function appendOcrRuledTableReview(page: OcrPageResult, regions: PdfRect[]): OcrPageResult {
  const pageIndex = page.pageIndex ?? page.pageNumber - 1;
  const mathLines = (page.lines ?? []).filter(({ text }) => MATH_INK.test(text));
  const reviews: OcrTableBlock[] = [];
  for (const [index, bbox] of regions.entries()) {
    if (!mathLines.some((line) => containsLine(bbox, line))) continue;
    const alreadyStructured = page.blocks.some((block) => {
      if (block.type !== 'table') return false;
      const rect = block.bbox ?? block.rect;
      const width = Math.min(rect.x + rect.width, bbox.x + bbox.width) - Math.max(rect.x, bbox.x);
      const height = Math.min(rect.y + rect.height, bbox.y + bbox.height) - Math.max(rect.y, bbox.y);
      return Math.max(0, width) * Math.max(0, height) >= bbox.width * bbox.height * 0.65;
    });
    if (alreadyStructured) continue;
    reviews.push({
      id: 'ocr-ruled-table-' + pageIndex + '-' + index, type: 'table',
      source: OCR_RULED_TABLE_REVIEW_SOURCE, verificationStatus: 'unverified',
      pageIndex, pageId: page.pageId, bbox, rect: bbox, rows: [],
    });
  }
  return reviews.length ? { ...page, blocks: [...page.blocks, ...reviews] } : page;
}

export async function inspectOcrRuledTable(
  page: OcrPageResult, raster: OcrEnginePageInput | undefined, signal: AbortSignal,
): Promise<OcrPageResult> {
  if (page.pageType !== 'scanned' || !raster?.pixelToPdfTransform || !raster.imageBytes.byteLength
    || !page.lines?.some(({ text }) => MATH_INK.test(text)) || typeof Worker === 'undefined' || signal.aborted) {
    return page;
  }

  const deadline = new AbortController();
  const stop = () => deadline.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timeout = setTimeout(stop, 1_500);
  let worker: Worker | undefined;
  try {
    const activeWorker = new Worker(new URL('./ocrRuledTableWorker.ts', import.meta.url), { type: 'module' });
    worker = activeWorker;
    const inspection = new Promise<PdfRect[]>((resolve, reject) => {
      activeWorker.onmessage = (event: MessageEvent<PdfRect[]>) => resolve(event.data);
      activeWorker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message));
      };
      const imageBytes = raster.imageBytes.slice();
      activeWorker.postMessage({ ...raster, imageBytes }, [imageBytes.buffer]);
    });
    const regions = await raceWithAbort(inspection, deadline.signal, 'inspect scanned table bounds');
    return appendOcrRuledTableReview(page, regions);
  } catch {
    return page;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    worker?.terminate();
  }
}
