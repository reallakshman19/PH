import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import type { PdfRect } from '../../writer-v2/types';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { visitOcrInkComponents } from '../preprocessing/ocrInkComponents';
import { rgbaToGrayscale } from '../preprocessing/ocrImagePreprocessor';
import {
  assembleAnswerGrid,
  canonicalAnswerHeading,
  parseAnswerPair,
  splitAnswerGridColumn,
  type AnswerGridCellRead,
  type AnswerGridRead,
  type AnswerGridSection,
} from './ocrAnswerGrid';

const BORDER = 12;
const SHEAR_PADDING = 96;
const INPUT_WIDTH = 320;
const INPUT_HEIGHT = 48;

interface RasterCell {
  column: number;
  strip: OffscreenCanvas;
  crop: PdfRect;
  original: PdfRect;
}

function drawingContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Answer grid raster is unavailable.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function filteredInk(canvas: OffscreenCanvas, threshold: number, maxWidth: number, maxHeight: number) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Answer grid pixels are unavailable.');
  const gray = rgbaToGrayscale(ctx.getImageData(0, 0, width, height).data, width, height);
  const mask = Uint8Array.from(gray, (pixel) => pixel < threshold ? 1 : 0);
  const ink = new Uint8Array(mask.length);
  visitOcrInkComponents(mask, width, height, (bounds, component, size) => {
    if (size < 6 || bounds.right - bounds.left > maxWidth || bounds.bottom - bounds.top > maxHeight) return;
    for (let i = 0; i < size; i += 1) ink[component[i]] = 1;
  });
  return ink;
}

function projectionRuns(counts: Uint32Array, minimum: number, gap: number) {
  const runs: { start: number; end: number; count: number }[] = [];
  for (let index = 0; index < counts.length; index += 1) {
    if (counts[index] < minimum) continue;
    const tail = runs[runs.length - 1];
    if (!tail || index - tail.end > gap) {
      runs.push({ start: index, end: index, count: 1 });
      continue;
    }
    tail.end = index;
    tail.count += 1;
  }
  return runs;
}

function collectCells(source: OffscreenCanvas): RasterCell[] {
  const { width, height } = source;
  const ink = filteredInk(source, 85, 72, 72);
  const xSums = new Uint32Array(width);
  for (let pixel = 0; pixel < ink.length; pixel += 1) xSums[pixel % width] += ink[pixel];
  const columns = projectionRuns(xSums, 5, 16).filter(({ count }) => count > 12);
  if (columns.length < 4 || columns.length > 16) return [];

  const cells: RasterCell[] = [];
  for (const [column, interval] of columns.entries()) {
    const left = Math.max(0, interval.start - 13);
    const right = Math.min(width, interval.end + 14);
    const stripWidth = right - left;
    const middle = (stripWidth - 1) / 2;
    const dots: [number, number][] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = left; x < right; x += 1) if (ink[y * width + x]) dots.push([x - left, y]);
    }
    const rows = new Uint32Array(height + 2 * SHEAR_PADDING);
    let bestSlope = 0;
    let bestEnergy = 0;
    for (let step = -38; step <= 38; step += 1) {
      const slope = step / 40;
      rows.fill(0);
      for (const [x, y] of dots) {
        const row = Math.round(y - slope * (x - middle)) + SHEAR_PADDING;
        if (row >= 0 && row < rows.length) rows[row] += 1;
      }
      const energy = rows.reduce((sum, value) => sum + value * value, 0);
      if (energy > bestEnergy) {
        bestSlope = slope;
        bestEnergy = energy;
      }
    }
    const strip = new OffscreenCanvas(stripWidth, rows.length);
    const ctx = drawingContext(strip);
    ctx.setTransform(1, -bestSlope, 0, 1, 0, SHEAR_PADDING + bestSlope * middle);
    ctx.drawImage(source, left, 0, stripWidth, height, 0, 0, stripWidth, height);
    const visible = filteredInk(strip, 95, 85, 45);
    rows.fill(0);
    for (let pixel = 0; pixel < visible.length; pixel += 1) rows[Math.floor(pixel / stripWidth)] += visible[pixel];
    for (const row of projectionRuns(rows, 3, 5)) {
      if (row.count < 8 || row.end - row.start > 45) continue;
      const top = Math.max(0, row.start - 5);
      const bottom = Math.min(strip.height, row.end + 6);
      const occupied = new Uint32Array(stripWidth);
      for (let y = top; y < bottom; y += 1) {
        for (let x = 0; x < stripWidth; x += 1) occupied[x] += visible[y * stripWidth + x];
      }
      const marks = projectionRuns(occupied, 2, stripWidth)[0];
      if (!marks || marks.count < 6) continue;
      const x0 = Math.max(0, marks.start - 6);
      const x1 = Math.min(stripWidth, marks.end + 7);
      const y0 = top - SHEAR_PADDING + Math.min(bestSlope * (x0 - middle), bestSlope * (x1 - middle));
      const y1 = bottom - SHEAR_PADDING + Math.max(bestSlope * (x0 - middle), bestSlope * (x1 - middle));
      cells.push({
        column, strip,
        crop: { x: x0, y: top, width: x1 - x0, height: bottom - top },
        original: { x: left + x0, y: y0, width: x1 - x0, height: y1 - y0 },
      });
    }
  }
  return cells.length >= 16 && cells.length <= 240 ? cells : [];
}

interface TextModel {
  session: InferenceSession;
  vocabulary: string[];
}

async function openModel(): Promise<TextModel> {
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = {
    wasm: new URL(wasmUrl, self.location.href).href,
    mjs: new URL(wasmModuleUrl, self.location.href).href,
  };
  const appBase = import.meta.env.BASE_URL.startsWith('.')
    ? new URL('../', self.location.href)
    : new URL(import.meta.env.BASE_URL, self.location.href);
  const base = new URL('ocr-models/', appBase);
  const response = await fetch(new URL('ppocr-v5-mobile-rec-vocabulary.json', base));
  if (!response.ok) throw new Error('Answer recognition vocabulary is unavailable.');
  const symbols: unknown = await response.json();
  if (!Array.isArray(symbols) || !symbols.every((symbol) => typeof symbol === 'string')) {
    throw new Error('Invalid answer recognition vocabulary.');
  }
  const session = await InferenceSession.create(new URL('ppocr-v5-mobile-rec.onnx', base).href, {
    executionProviders: ['wasm'],
  });
  return { session, vocabulary: ['', ...symbols, ' '] };
}

async function readText(model: TextModel, image: OffscreenCanvas, crop: PdfRect, widen = 1) {
  const padded = new OffscreenCanvas(Math.round(crop.width * 2 * widen) + 32, crop.height * 2 + 28);
  drawingContext(padded).drawImage(
    image, crop.x, crop.y, crop.width, crop.height, 16, 14, crop.width * 2 * widen, crop.height * 2,
  );
  const resized = new OffscreenCanvas(Math.min(INPUT_WIDTH, Math.ceil(INPUT_HEIGHT * padded.width / padded.height)), INPUT_HEIGHT);
  const ctx = drawingContext(resized);
  ctx.drawImage(padded, 0, 0, resized.width, resized.height);
  const rgba = ctx.getImageData(0, 0, resized.width, resized.height).data;
  const plane = INPUT_WIDTH * INPUT_HEIGHT;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < INPUT_HEIGHT; y += 1) {
    for (let x = 0; x < resized.width; x += 1) {
      const index = y * INPUT_WIDTH + x;
      const pixel = 4 * (y * resized.width + x);
      for (let channel = 0; channel < 3; channel += 1) {
        input[channel * plane + index] = rgba[pixel + 2 - channel] / 127.5 - 1;
      }
    }
  }
  const { session, vocabulary } = model;
  const tensor = new Tensor('float32', input, [1, 3, INPUT_HEIGHT, INPUT_WIDTH]);
  const out = (await session.run({ [session.inputNames[0]]: tensor }))[session.outputNames[0]];
  const [_, steps, classes] = out.dims;
  if (!(out.data instanceof Float32Array) || classes !== vocabulary.length) throw new Error('Invalid answer model output.');
  const characters: string[] = [];
  const confidence: number[] = [];
  let previous = 0;
  for (let step = 0; step < steps; step += 1) {
    const start = step * classes;
    let best = 0;
    for (let i = 1; i < classes; i += 1) if (out.data[start + i] > out.data[start + best]) best = i;
    if (best && best !== previous) {
      characters.push(vocabulary[best]);
      confidence.push(out.data[start + best]);
    }
    previous = best;
  }
  return {
    text: characters.join('').trim(),
    confidence: confidence.length ? confidence.reduce((sum, value) => sum + value, 0) / confidence.length : 0,
  };
}

async function readRotatedInk(model: TextModel, source: OffscreenCanvas, region: PdfRect, angle: number) {
  const left = Math.max(BORDER, Math.floor(region.x));
  const top = Math.max(BORDER, Math.floor(region.y));
  const width = Math.min(source.width - left, Math.ceil(region.x + region.width) - left);
  const height = Math.min(source.height - top, Math.ceil(region.y + region.height) - top);
  if (width <= 0 || height <= 0) return;
  const rotated = new OffscreenCanvas(width + 60, height + 60);
  const ctx = drawingContext(rotated);
  ctx.translate(rotated.width / 2, rotated.height / 2);
  ctx.rotate(angle * Math.PI / 180);
  ctx.drawImage(source, left, top, width, height, -width / 2, -height / 2, width, height);
  const marks = filteredInk(rotated, 95, 100, 65);
  let x0 = rotated.width;
  let y0 = rotated.height;
  let x1 = 0;
  let y1 = 0;
  for (let i = 0; i < marks.length; i += 1) {
    if (!marks[i]) continue;
    x0 = Math.min(x0, i % rotated.width);
    y0 = Math.min(y0, Math.floor(i / rotated.width));
    x1 = Math.max(x1, i % rotated.width);
    y1 = Math.max(y1, Math.floor(i / rotated.width));
  }
  if (x1 <= x0 || y1 <= y0) return;
  return readText(model, rotated, { x: x0 - 6, y: y0 - 6, width: x1 - x0 + 13, height: y1 - y0 + 13 }, 1.75);
}

async function readHeading(model: TextModel, source: OffscreenCanvas, cell: RasterCell, initial: AnswerGridRead) {
  if (initial.confidence >= 0.85 && canonicalAnswerHeading(initial.text)) return initial;
  // A short heading can span past the first answer column.
  const crop = { ...cell.original, width: cell.original.width + 38, height: cell.original.height + 2 };
  const candidates: AnswerGridRead[] = [];
  for (const angle of [15, 22, 30, 38]) {
    const read = await readRotatedInk(model, source, crop, angle);
    if (!read || read.confidence < 0.68) continue;
    const heading = canonicalAnswerHeading(read.text);
    if (heading) candidates.push({ ...initial, ...read, text: heading });
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  return candidates.find((read) => candidates.filter(({ text }) => text === read.text).length >= 2) ?? initial;
}

async function rereadAnswer(
  model: TextModel, source: OffscreenCanvas, cell: RasterCell, expectedNumber: number,
) {
  const crop = { ...cell.original, x: cell.original.x - 4, width: cell.original.width + 8 };
  const candidates: Array<{ letter: string; text: string; confidence: number }> = [];
  for (const angle of [10, 15, 0]) {
    const read = await readRotatedInk(model, source, crop, angle);
    if (!read || read.confidence < 0.65) continue;
    const answer = parseAnswerPair(read.text);
    if (answer?.number === expectedNumber) candidates.push({ ...read, letter: answer.letter });
  }
  if (candidates.length < 2 || new Set(candidates.map(({ letter }) => letter)).size !== 1) return;
  return candidates.sort((a, b) => b.confidence - a.confidence)[0];
}

async function recognizeAnswerGrid(page: OcrEnginePageInput): Promise<AnswerGridSection[] | null> {
  if (!page.pixelToPdfTransform) return null;
  const bitmap = await createImageBitmap(new Blob([page.imageBytes.slice().buffer]));
  const canvas = new OffscreenCanvas(bitmap.width + 2 * BORDER, bitmap.height + 2 * BORDER);
  try {
    drawingContext(canvas).drawImage(bitmap, BORDER, BORDER);
  } finally {
    bitmap.close();
  }
  const cells = collectCells(canvas);
  if (!cells.length) return null;
  const model = await openModel();
  try {
    const reads: AnswerGridCellRead[] = [];
    const rasterCellsByRead = new Map<AnswerGridCellRead, RasterCell>();
    for (const cell of cells) {
      const value = await readText(model, cell.strip, cell.crop);
      const bbox = projectRectWithAffineTransform(
        { ...cell.original, x: cell.original.x - BORDER, y: cell.original.y - BORDER },
        page.pixelToPdfTransform,
      );
      const read = { ...value, bbox, column: cell.column, top: cell.crop.y };
      reads.push(read);
      rasterCellsByRead.set(read, cell);
    }
    const columnCount = cells[cells.length - 1].column + 1;
    const headings: AnswerGridRead[] = [];
    let retries = 0;
    for (let column = 0; column < columnCount; column += 1) {
      const groups = splitAnswerGridColumn(reads.filter((read) => read.column === column));
      if (!groups) return null;
      for (const group of groups) {
        const answers = column === 0 ? group.slice(1) : group;
        if (column === 0) {
          const heading = group[0];
          headings.push(await readHeading(model, canvas, rasterCellsByRead.get(heading)!, heading));
        }
        for (const [row, read] of answers.entries()) {
          const expectedNumber = row * columnCount + column + 1;
          if (parseAnswerPair(read.text)?.number === expectedNumber && read.confidence >= 0.55) continue;
          if (++retries > 5) return null;
          const verified = await rereadAnswer(model, canvas, rasterCellsByRead.get(read)!, expectedNumber);
          if (!verified) return null;
          read.text = verified.text;
          read.confidence = verified.confidence;
        }
      }
    }
    return assembleAnswerGrid(reads, headings);
  } finally {
    await model.session.release();
  }
}

declare const self: {
  location: Location;
  onmessage: ((event: MessageEvent<OcrEnginePageInput>) => void) | null;
  postMessage: (result: AnswerGridSection[] | null) => void;
};

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await recognizeAnswerGrid(data));
  } catch {
    self.postMessage(null);
  }
};
