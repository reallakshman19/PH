import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { rasterizeRegionForOcrWithOptionalWorker } from '../ocrWorkerRasterBridge';
import { normalizeOcrText, type OcrAnyBlock, type OcrLine, type OcrPageResult, type OcrTableBlock, type OcrWord, type PdfRect } from '../types';
import type { AnswerGridRead, AnswerGridSection } from './ocrAnswerGrid';

const ANSWER_ANCHOR = /^\d{1,2}[\s.,:)]*[a-d][.,:)]?$/iu;

function answerGridRegion(page: OcrPageResult): PdfRect | undefined {
  const transform = page.viewportTransform;
  if (page.pageType !== 'scanned' || page.geometryProvenance !== 'pdf-user-space-v2'
    || !transform || !page.width || !page.height) return;
  const anchors = (page.words ?? [])
    .filter(({ text }) => ANSWER_ANCHOR.test(text.normalize('NFKC').trim()))
    .map(({ bbox }) => projectRectWithAffineTransform(bbox, transform));
  if (anchors.length < 8) return;

  const heights = anchors.map(({ height }) => height).sort((a, b) => a - b);
  const height = heights[Math.floor(heights.length / 2)];
  const left = Math.min(...anchors.map(({ x }) => x));
  const right = Math.max(...anchors.map(({ x, width }) => x + width));
  const top = Math.min(...anchors.map(({ y }) => y));
  const bottom = Math.max(...anchors.map(({ y, height: h }) => y + h));
  if (height < 2 || right - left < page.width * 0.28 || bottom - top > page.height * 0.35) return;

  // The curved gutter can hide the first few columns from the primary OCR.
  const x = Math.max(0, left - height * 18);
  const y = Math.max(0, top - height * 5);
  const displayRegion = {
    x, y,
    width: Math.min(page.width, right + height * 6) - x,
    height: Math.min(page.height, bottom + height * 14) - y,
  };
  const [a, b, c, d, e, f] = transform;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-9) return;
  return projectRectWithAffineTransform(displayRegion, [
    d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant,
  ]);
}

function bounds(items: readonly { bbox: PdfRect }[]): PdfRect {
  const x = Math.min(...items.map(({ bbox }) => bbox.x));
  const y = Math.min(...items.map(({ bbox }) => bbox.y));
  return {
    x, y,
    width: Math.max(...items.map(({ bbox }) => bbox.x + bbox.width)) - x,
    height: Math.max(...items.map(({ bbox }) => bbox.y + bbox.height)) - y,
  };
}

function overlapArea(left: PdfRect, right: PdfRect): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return Math.max(0, width) * Math.max(0, height);
}

function isCovered(rect: PdfRect, reads: readonly AnswerGridRead[]): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  const overlap = reads.reduce((area, { bbox }) => area + overlapArea(rect, bbox), 0);
  return overlap >= 0.4 * rect.width * rect.height;
}

export function mergeAnswerGrid(page: OcrPageResult, sections: AnswerGridSection[]): OcrPageResult {
  const pageIndex = page.pageIndex ?? page.pageNumber - 1;
  const reads = sections.flatMap(({ heading, rows }) => [heading, ...rows.flat()]);
  const gridBounds = sections.map(({ heading, rows }) => bounds([heading, ...rows.flat()]));
  const overlapsGrid = (bbox: PdfRect) => bbox.width > 0 && bbox.height > 0
    && gridBounds.some((grid) => overlapArea(bbox, grid) >= 0.8 * bbox.width * bbox.height);
  const words = (page.words ?? []).filter(({ bbox }) => !isCovered(bbox, reads));
  const wordsById = new Map(words.map((word) => [word.id, word]));
  const lines = (page.lines ?? []).flatMap((line) => {
    if (!line.wordIds.length) return isCovered(line.bbox, reads) ? [] : [line];
    const retained = line.wordIds.flatMap((id) => {
      const word = wordsById.get(id);
      return word ? [word] : [];
    });
    if (retained.length === line.wordIds.length) return [line];
    if (!retained.length) return [];
    const bbox = bounds(retained);
    return [{
      ...line, bbox, rect: bbox,
      text: retained.map(({ text }) => text).join(' '),
      wordIds: retained.map(({ id }) => id),
    }];
  });
  const linesById = new Map(lines.map((line) => [line.id, line]));
  const originalLinesById = new Map(page.lines?.map((line) => [line.id, line]));
  const blocks: OcrAnyBlock[] = page.blocks.flatMap((block) => {
    if (block.type === 'table' && block.rows?.some(({ cells }) => cells.some(({ bbox }) => overlapsGrid(bbox)))) {
      // The original inferred grid cells span gutters and can overlap the verified
      // table even when their intersection with a single text glyph is small.
      const rows = block.rows.map((row) => ({
        ...row, cells: row.cells.filter(({ bbox }) => !overlapsGrid(bbox)),
      })).filter(({ cells }) => cells.some(({ text }) => text.trim()));
      if (!rows.length) return [];
      const bbox = bounds(rows.flatMap(({ cells }) => cells));
      return [{
        ...block, rows, bbox, rect: bbox,
        lineIds: block.lineIds?.filter((id) => linesById.has(id)),
        wordIds: block.wordIds?.filter((id) => wordsById.has(id)),
        text: rows.map(({ cells }) => cells.map(({ text }) => text).join(' ')).join('\n'),
      }];
    }
    const blockLines = (block.lineIds ?? []).flatMap((id) => linesById.get(id) ?? []);
    const blockWords = (block.wordIds ?? []).flatMap((id) => wordsById.get(id) ?? []);
    const unchanged = blockLines.length === (block.lineIds?.length ?? 0)
      && blockWords.length === (block.wordIds?.length ?? 0)
      && !blockLines.some((line) => line !== originalLinesById.get(line.id));
    if (unchanged) return isCovered(block.bbox ?? block.rect, reads)
      && !blockLines.length && !blockWords.length ? [] : [block];
    const members = blockLines.length ? blockLines : blockWords;
    if (!members.length) return [];
    const bbox = bounds(members);
    return [{
      ...block, bbox, rect: bbox,
      text: members.map(({ text }) => text).join(blockLines.length ? '\n' : ' '),
      wordIds: blockWords.map(({ id }) => id),
      lineIds: blockLines.map(({ id }) => id),
    }];
  });

  const addLine = (blockId: string, lineIndex: number, cells: AnswerGridRead[]): OcrLine => {
    const id = blockId + '-row-' + lineIndex;
    const lineWords: OcrWord[] = cells.map((cell, column) => ({
      ...cell, id: id + '-word-' + column, blockId, lineId: id,
      pageIndex, pageId: page.pageId, normalizedText: normalizeOcrText(cell.text),
    }));
    const bbox = bounds(cells);
    const line = {
      id, blockId, pageIndex, pageId: page.pageId, bbox, rect: bbox,
      text: cells.map(({ text }) => text).join(' '),
      confidence: cells.reduce((sum, cell) => sum + cell.confidence, 0) / cells.length,
      wordIds: lineWords.map((word) => word.id),
    };
    words.push(...lineWords);
    lines.push(line);
    return line;
  };

  for (const [index, { heading, rows }] of sections.entries()) {
    const id = 'answer-grid-' + pageIndex + '-' + index;
    const headingLine = addLine(id, 0, [heading]);
    const dataLines = rows.map((row, rowIndex) => addLine(id, rowIndex + 1, row));
    const tableLines = [headingLine, ...dataLines];
    const bbox = gridBounds[index];
    const firstRow = rows[0];
    const headerCells = firstRow.map(({ bbox: columnBox }, column) => column === 0
      ? { ...heading, id: id + '-heading' }
      : {
          text: '', confidence: heading.confidence, id: id + '-heading-' + column,
          bbox: {
            ...columnBox,
            x: columnBox.x + heading.bbox.x - firstRow[0].bbox.x,
            y: columnBox.y + heading.bbox.y - firstRow[0].bbox.y,
          },
        });
    const table: OcrTableBlock = {
      id, type: 'table', pageIndex, pageId: page.pageId, bbox, rect: bbox,
      text: tableLines.map(({ text }) => text).join('\n'),
      confidence: tableLines.reduce((sum, line) => sum + line.confidence, 0) / tableLines.length,
      lineIds: tableLines.map((line) => line.id),
      wordIds: tableLines.flatMap(({ wordIds }) => wordIds),
      rows: [
        { id: headingLine.id, cells: headerCells },
        ...rows.map((row, rowIndex) => ({
          id: dataLines[rowIndex].id,
          cells: row.map((cell, column) => ({ ...cell, id: id + '-cell-' + rowIndex + '-' + column })),
        })),
      ],
    };
    blocks.push(table);
  }
  return { ...page, blocks, lines, words };
}

export async function recoverOcrAnswerGrid(input: {
  page: OcrPageResult;
  pdfBytes: Uint8Array;
  maxCanvasPixels: number;
  budgetMs: number;
  signal: AbortSignal;
}): Promise<OcrPageResult> {
  const { page } = input;
  if (input.budgetMs < 1000 || input.signal.aborted || typeof Worker === 'undefined') return page;
  const region = answerGridRegion(page);
  if (!region) return page;
  const deadline = new AbortController();
  const stop = () => deadline.abort();
  input.signal.addEventListener('abort', stop, { once: true });
  const timeout = setTimeout(stop, input.budgetMs);
  let worker: Worker | undefined;
  try {
    const raster = await rasterizeRegionForOcrWithOptionalWorker({
      useWorker: true,
      pdfBytes: input.pdfBytes,
      pageIndex: page.pageIndex ?? page.pageNumber - 1,
      region,
      scale: 4,
      maxCanvasPixels: Math.min(input.maxCanvasPixels, 8_000_000),
      preprocessing: { mode: 'none' },
      signal: deadline.signal,
    });
    const activeWorker = new Worker(new URL('./ocrAnswerGridWorker.ts', import.meta.url), { type: 'module' });
    worker = activeWorker;
    const recognition = new Promise<AnswerGridSection[] | null>((resolve, reject) => {
      activeWorker.onmessage = (event: MessageEvent<AnswerGridSection[] | null>) => resolve(event.data);
      activeWorker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message));
      };
      activeWorker.postMessage(raster, [raster.imageBytes.buffer]);
    });
    const sections = await raceWithAbort(recognition, deadline.signal, 'read numbered answer grid');
    return sections ? mergeAnswerGrid(page, sections) : page;
  } catch {
    return page;
  } finally {
    clearTimeout(timeout);
    input.signal.removeEventListener('abort', stop);
    worker?.terminate();
  }
}
