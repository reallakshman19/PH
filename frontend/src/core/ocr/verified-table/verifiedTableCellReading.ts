import type { TesseractWorkerLike } from '../engines/tesseractJsEngine';
import { preprocessOcrImageData, type OcrPreprocessingOptions } from '../preprocessing/ocrImagePreprocessor';
import { compareFieldReads, hasPossibleMissingPoint, type FieldRead } from './verifiedTableFieldEvidence';
import type { DraftRect } from './verifiedTableGeometry';
import type { VerifiedTableCell } from './verifiedTableTypes';

export type PreparedCellReading =
  | { kind: 'blank' | 'unread' }
  | {
    kind: 'prepared';
    original: OffscreenCanvas;
    cleaned: OffscreenCanvas;
    gray: Uint8Array;
    crop: DraftRect;
    grayWidth: number;
  };

function padded(source: OffscreenCanvas, box: DraftRect, scale: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(Math.ceil(box.width * scale) + 24, Math.ceil(box.height * scale) + 24);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, box.x, box.y, box.width, box.height, 12, 12, box.width * scale, box.height * scale);
  return canvas;
}

type InkBounds = { gray: Uint8Array } & (
  { kind: 'blank' | 'unread' }
  | { kind: 'prepared'; crop: DraftRect; scale: number; pixels: ImageData }
);

function inspectCellInk(source: OffscreenCanvas): InkBounds {
  const { width, height } = source;
  const pixels = source.getContext('2d')!.getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  let left = width;
  let right = 0;
  let top = height;
  let bottom = 0;
  let ink = 0;
  let darkerThanPaper = false;
  for (let j = 0; j < gray.length; j++) {
    const i = 4 * j;
    const value = (pixels.data[i] * 2 + pixels.data[i + 1] * 5 + pixels.data[i + 2]) >> 3;
    gray[j] = value;
    if (value < 235) darkerThanPaper = true;
    if (value < 159) {
      const x = j % width;
      const y = Math.floor(j / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      ink++;
    } else {
      pixels.data.fill(255, i, i + 3);
    }
  }

  if (!darkerThanPaper) return { kind: 'blank', gray };
  if (ink < 9 || right - left < 3 || bottom - top < 4 || ink > width * height * .62) return { kind: 'unread', gray };

  const x = Math.max(0, left - 2);
  const y = Math.max(0, top - 2);
  const crop = { x, y, width: Math.min(width, right + 3) - x, height: Math.min(height, bottom + 3) - y };
  const scale = Math.min(2.25, Math.max(1, 48 / crop.height), Math.max(1, 1300 / crop.width));
  return { kind: 'prepared', gray, crop, scale, pixels };
}

function canvasWithPixels(pixels: ImageData) {
  const canvas = new OffscreenCanvas(pixels.width, pixels.height);
  canvas.getContext('2d')!.putImageData(pixels, 0, 0);
  return canvas;
}

function cleanCell(source: OffscreenCanvas, options: OcrPreprocessingOptions) {
  const pixels = source.getContext('2d')!.getImageData(0, 0, source.width, source.height);
  return canvasWithPixels(preprocessOcrImageData(pixels, options));
}

export function prepareVerifiedTableCell(source: OffscreenCanvas, options?: OcrPreprocessingOptions): PreparedCellReading {
  const { width, height } = source;
  if (width < 3 || height < 4 || width * height > 2_000_000) return { kind: 'unread' };
  const raw = inspectCellInk(source);
  const useCleanup = options && options.mode !== 'none';
  if (raw.kind === 'prepared') {
    const original = padded(source, raw.crop, raw.scale);
    const cleaned = useCleanup ? cleanCell(original, options)
      : padded(canvasWithPixels(raw.pixels), raw.crop, raw.scale);
    return { kind: 'prepared', original, cleaned, gray: raw.gray, crop: raw.crop, grayWidth: width };
  }
  if (!useCleanup) return { kind: raw.kind };

  // Use treated pixels to locate faint ink, then project the same bounds
  // onto the original cell so both readings retain independent evidence.
  const treated = cleanCell(source, options);
  const recovered = inspectCellInk(treated);
  if (recovered.kind !== 'prepared') return { kind: raw.kind };
  const { crop, scale } = recovered;
  return {
    kind: 'prepared', original: padded(source, crop, scale), cleaned: padded(treated, crop, scale),
    gray: raw.gray, crop, grayWidth: width,
  };
}

async function recognize(worker: TesseractWorkerLike, canvas: OffscreenCanvas): Promise<FieldRead | undefined> {
  const { data } = await worker.recognize(await canvas.convertToBlob({ type: 'image/png' }));
  const text = data.text?.normalize('NFC').replace(/\p{Cc}+/gu, ' ').replace(/\s+/gu, ' ').trim();
  const confidence = data.confidence ?? 0;
  if (!text || text.length > 300 || !Number.isFinite(confidence) || confidence < 45) return;
  return { text, confidence };
}

export async function readVerifiedTableCell(
  worker: TesseractWorkerLike,
  reading: PreparedCellReading,
  cell: VerifiedTableCell,
): Promise<VerifiedTableCell> {
  if (reading.kind !== 'prepared') return { ...cell, status: reading.kind };

  const original = await recognize(worker, reading.original);
  const cleaned = await recognize(worker, reading.cleaned);
  const maybeNumber = /^[+−-]?\d{2,}[ ]*(?:[A-Za-z]{1,5})?$/u.test(original?.text || cleaned?.text || '');
  let possiblePoint = false;
  if (maybeNumber) {
    const { gray, crop, grayWidth } = reading;
    const center = new Uint8Array(crop.width * crop.height);
    for (let y = 0; y < crop.height; y++) {
      const start = (crop.y + y) * grayWidth + crop.x;
      center.set(gray.subarray(start, start + crop.width), y * crop.width);
    }
    possiblePoint = hasPossibleMissingPoint(center, crop.width, crop.height);
  }

  const evidence = compareFieldReads(original, cleaned, possiblePoint);
  const candidates = [original?.text, cleaned?.text].filter((value): value is string => value !== undefined);
  return {
    ...cell,
    evidence,
    text: evidence.outcome === 'agreement' ? original?.text ?? '' : '',
    status: evidence.outcome === 'agreement' ? 'candidate' : evidence.outcome === 'unread' ? 'unread' : 'review-required',
    alternatives: [...new Set(candidates)],
    tesseractText: original?.text,
  };
}
