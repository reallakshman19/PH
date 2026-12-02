import { createDefaultTesseractWorker, type TesseractRecognizeData, type TesseractTextNode, type TesseractWorkerLike } from '../engines/tesseractJsEngine';
import { rereadStructuredField } from './ocrFieldReread';
import { rgbaToGrayscale } from '../preprocessing/ocrImagePreprocessor';
import {
  detectRuledTableGrid, interpolateRow, linkQuestionAnchors, type ChoiceAnchor, type DraftPoint, type DraftRect, type StructureRead,
} from './ocrStructuredGeometry';
import { divideTableCrop, trimBlankSectionMargin, type TableDivider } from './ocrTableDivider';
import type { DividedTableSection, DividedTableDraft, StructureKind, StructuredDraft, StructuredField, StructuredQuestion } from './ocrStructuredDraft';

function words(data: TesseractRecognizeData): TesseractTextNode[] {
  if (data.words?.length) return data.words;
  return (data.blocks ?? []).flatMap(block => (block.paragraphs ?? []).flatMap(paragraph =>
    (paragraph.lines ?? []).flatMap(line => line.words ?? [])));
}

function bound(box: DraftRect, width: number, height: number): DraftRect {
  const x = Math.max(0, Math.floor(box.x)), y = Math.max(0, Math.floor(box.y));
  return { x, y, width: Math.max(1, Math.min(width, Math.ceil(box.x + box.width)) - x),
    height: Math.max(1, Math.min(height, Math.ceil(box.y + box.height)) - y) };
}

function outputText(text?: string) {
  return text?.normalize('NFC').replace(/\p{Cc}+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 300);
}

async function read(
  worker: TesseractWorkerLike, bitmap: ImageBitmap, box: DraftRect,
  mode: '6' | '11', whitelist = '', factor = 1,
): Promise<TesseractRecognizeData> {
  const { x, y, width, height } = box;
  const canvas = new OffscreenCanvas(Math.ceil(width * factor), Math.ceil(height * factor));
  const ctx = canvas.getContext('2d');
  if (!ctx) return {};
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(factor, factor);
  ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  await worker.setParameters?.({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: whitelist });
  return (await worker.recognize(await canvas.convertToBlob({ type: 'image/png' }), {}, { blocks: true })).data;
}

function absoluteReads(data: TesseractRecognizeData, crop: DraftRect, factor: number): StructureRead[] {
  return words(data).flatMap(word => {
    const { x0, x1, y0, y1 } = word.bbox ?? {};
    const text = outputText(word.text);
    if (!text || x0 === undefined || x1 === undefined || y0 === undefined || y1 === undefined
      || ![x0,x1,y0,y1].every(Number.isFinite)
      || x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0 || x1 > crop.width * factor + 1 || y1 > crop.height * factor + 1) return [];
    return [{ text, confidence: word.confidence ?? 0,
      box: { x: crop.x + x0 / factor, y: crop.y + y0 / factor, width: (x1 - x0) / factor, height: (y1 - y0) / factor } }];
  });
}

async function tableDraft(worker: TesseractWorkerLike, bitmap: ImageBitmap | OffscreenCanvas): Promise<Extract<StructuredDraft, {kind:'table'}> | null> {
  const scale = Math.min(1, 850 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  const grid = detectRuledTableGrid(rgbaToGrayscale(ctx.getImageData(0, 0, w, h).data, w, h), w, h);
  if (!grid) return null;
  const sx = bitmap.width / w, sy = bitmap.height / h;
  const rows: StructuredField[][] = [];
  // Limit the number of Tesseract calls by accepting a bounded table shape.
  if ((grid.rows.length - 1) * (grid.columns.length - 1) > 36) return null;
  const deadline = performance.now() + 34_000;
  for (let row = 1; row < grid.rows.length; row++) {
    const cells: StructuredField[] = [];
    for (let col = 1; col < grid.columns.length; col++) {
      const left = grid.columns[col - 1] + 3, right = grid.columns[col] - 3;
      const range = [left, ...grid.rows[row].map(p => p.x).filter(x => x > left && x < right), right];
      const rail = (line: DraftPoint[], shift: number, xs: number[]) =>
        xs.map(x => ({ x: x * sx, y: (interpolateRow(line, x) + shift) * sy }));
      const top = rail(grid.rows[row - 1], 3, range);
      const lower = rail(grid.rows[row], -3, [...range].reverse());
      const y = Math.min(...top.map(p => p.y)), bottom = Math.max(...lower.map(p => p.y));
      const box = bound({ x: left * sx, y, width: (right - left) * sx, height: bottom - y }, bitmap.width, bitmap.height);
      if (performance.now() >= deadline) { cells.push({ box, evidence: { outcome: 'unread' } }); continue; }
      // Rectify within the printed cell only. Each output column samples
      // the verified ink interval between the two curved row boundaries.
      const middle = (left + right) / 2;
      const cellHeight = Math.max(1, Math.ceil((interpolateRow(grid.rows[row], middle)
        - interpolateRow(grid.rows[row - 1], middle) - 6) * sy));
      const flat = new OffscreenCanvas(box.width + 12, cellHeight + 12);
      const flatCtx = flat.getContext('2d');
      if (!flatCtx) return null;
      flatCtx.fillStyle = '#fff'; flatCtx.fillRect(0, 0, flat.width, flat.height);
      for (let x = 0; x < box.width; x++) {
        const inputX = box.x + x;
        const start = (interpolateRow(grid.rows[row - 1], inputX / sx) + 3) * sy;
        const end = (interpolateRow(grid.rows[row], inputX / sx) - 3) * sy;
        if (end > start) flatCtx.drawImage(bitmap, inputX, start, 1, end - start, x + 6, 6, 1, cellHeight);
      }
      cells.push(await rereadStructuredField(worker, flat, box, 'cell'));
    }
    rows.push(cells);
  }
  return { kind: 'table', rows, width: bitmap.width, height: bitmap.height };
}

async function questionDraft(worker: TesseractWorkerLike, bitmap: ImageBitmap): Promise<StructuredDraft | null> {
  const w = bitmap.width, h = bitmap.height;
  if (w < 180 || h < 160) return null;
  const reads: StructureRead[] = [];
  const lane = async (left: number, right: number, whitelist: string) => {
    const box = bound({ x: left * w, y: 0, width: (right - left) * w, height: h }, w, h);
    const factor = Math.min(2, Math.max(1, 2400 / h));
    return absoluteReads(await read(worker, bitmap, box, '6', whitelist, factor), box, factor);
  };
  for (const [left, right] of [[0,.043],[.004,.047],[.008,.050],[0,.039]]) {
    reads.push(...await lane(left, right, '0123456789.)'));
  }
  // Retry only isolated number rows between nonconsecutive punctuation
  // anchors. The second pass reads pixels; expected numbers are not supplied.
  const explicit = reads.filter(r => /^\d{1,3}[.)]$/u.test(r.text) && r.confidence >= 55);
  const seenY: number[] = [];
  for (const candidate of reads.slice()) {
    if (!/^\d/u.test(candidate.text) || explicit.some(r => Math.abs(r.box.y - candidate.box.y) < candidate.box.height * .55)
      || candidate.box.x > w * .031 || seenY.some(y => Math.abs(y - candidate.box.y) < candidate.box.height * .76)) continue;
    const previous = explicit.filter(r => r.box.y < candidate.box.y).sort((a,b) => b.box.y - a.box.y)[0];
    const next = explicit.filter(r => r.box.y > candidate.box.y).sort((a,b) => a.box.y - b.box.y)[0];
    if (!previous || !next || Number.parseInt(next.text) - Number.parseInt(previous.text) !== 2
      || seenY.length >= 4) continue;
    seenY.push(candidate.box.y);
    const box = bound({ x: Math.max(0, candidate.box.x - candidate.box.height * .57),
      y: candidate.box.y - candidate.box.height * .38, width: candidate.box.height * 2.6,
      height: candidate.box.height * 1.8 }, w, h);
    const factor = candidate.box.height < 21 ? 2 : 1.6;
    const data = await read(worker, bitmap, box, '6', '0123456789.)', factor);
    reads.push(...absoluteReads(data, box, factor));
  }
  const labels: ChoiceAnchor[] = [];
  for (const [i, center] of [.057,.287,.517,.747].entries()) {
    for (const [offset, half] of [[-.003,.018],[.003,.018],[.004,.027]]) {
      const recognized = await lane(center + offset - half, center + offset + half, 'abcd()');
      for (const item of recognized) {
        const match = item.text.match(/^\(([a-d])\)$/u);
        if (match && item.confidence >= 44) {
          labels.push({ box: item.box, confidence: item.confidence, lane: i, label: match[1] as ChoiceAnchor['label'] });
        }
      }
    }
  }
  const associations = linkQuestionAnchors(reads, labels, h);
  if (!associations.length) return null;
  const questions: StructuredQuestion[] = [];
  // Preserve associations even when a very large selection outlives the
  // text budget. Leave the remaining fields explicitly unresolved.
  const deadline = performance.now() + 34_000;
  for (const q of associations) {
    const question: StructuredQuestion = { number: q.number.n, anchor: q.number.box };
    questions.push(question);
    if (!q.complete) continue;
    const options: NonNullable<StructuredQuestion['options']> = [];
    for (const [index, marker] of q.options.entries()) {
      const pairedRows = q.options[0].lane === q.options[2].lane;
      const sameLine = (!pairedRows || index % 2 === 0) ? q.options[index + 1] : undefined;
      const nextRow = pairedRows && index < 2 ? q.options[index + 2] : undefined;
      const startX = marker.box.x + marker.box.width;
      const endX = sameLine ? sameLine.box.x - 1 : w;
      const top = Math.max(q.number.box.y + q.number.box.height, marker.box.y - marker.box.height * .62);
      const bottom = Math.min(q.bottom, nextRow ? nextRow.box.y - 2 : h, marker.box.y + marker.box.height * 2.0);
      if (endX - startX < 4 || bottom - top < 4) break;
      const box = bound({ x: startX, y: top, width: endX - startX, height: bottom - top }, w, h);
      let field: StructuredField = { box, evidence: { outcome: 'unread' } };
      if (performance.now() < deadline) {
        const canvas = new OffscreenCanvas(box.width, box.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
          field = await rereadStructuredField(worker, canvas, box, 'choice');
        }
      }
      options.push({ label: marker.label, labelBox: marker.box, ...field });
    }
    if (options.length === 4) question.options = options;
  }
  return { kind: 'questions', questions, width: w, height: h };
}

async function dividedTable(worker: TesseractWorkerLike, bitmap: ImageBitmap, divider: TableDivider): Promise<DividedTableDraft> {
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(width, height).getContext('2d');
  if (!ctx) return { status: 'unsafe-divider' };
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0);
  const gray = rgbaToGrayscale(ctx.getImageData(0, 0, width, height).data, width, height);
  const geometry = divideTableCrop(gray, width, height, divider);
  if (!geometry) return { status: 'unsafe-divider' };
  // Each crop must contain its own detected outer edges and consistent inner
  // rules. The user divider never enters the raster as a synthetic ruling.
  const read = async (source: DraftRect): Promise<DividedTableSection> => {
    const trimmed = trimBlankSectionMargin(gray, width, source);
    const section = new OffscreenCanvas(trimmed.width, trimmed.height);
    const out = section.getContext('2d');
    if (!out) return { source, rows: null };
    out.fillStyle = '#fff';
    out.fillRect(0, 0, trimmed.width, trimmed.height);
    out.drawImage(bitmap, trimmed.x, trimmed.y, trimmed.width, trimmed.height, 0, 0, trimmed.width, trimmed.height);
    const draft = await tableDraft(worker, section);
    const rows = draft?.rows.map(row => row.map(cell => ({
      ...cell, box: { ...cell.box, x: cell.box.x + trimmed.x, y: cell.box.y + trimmed.y },
    }))) ?? null;
    return { source, rows };
  };
  return { status: 'sections', width, height, sections: [await read(geometry[0]), await read(geometry[1])] };
}

self.onmessage = async ({ data }: MessageEvent<{ kind: StructureKind; bytes: Uint8Array; divider?: TableDivider }>) => {
  let bitmap: ImageBitmap | undefined;
  let worker: TesseractWorkerLike | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([data.bytes.slice().buffer]));
    if (bitmap.width * bitmap.height > 10_000_000 || bitmap.width < 90 || bitmap.height < 65) {
      self.postMessage(null); return;
    }
    worker = await createDefaultTesseractWorker('eng');
    self.postMessage(data.divider && data.kind === 'table'
      ? await dividedTable(worker, bitmap, data.divider)
      : data.kind === 'table' ? await tableDraft(worker, bitmap) : await questionDraft(worker, bitmap));
  } catch {
    self.postMessage(null);
  } finally {
    bitmap?.close();
    await worker?.terminate().catch(() => undefined);
  }
};
