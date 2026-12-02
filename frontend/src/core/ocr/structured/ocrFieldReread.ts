import type { TesseractWorkerLike } from '../engines/tesseractJsEngine';
import type { DraftRect } from './ocrStructuredGeometry';
import type { StructuredField } from './ocrStructuredDraft';
import { compareFieldReads, hasPossibleMissingPoint, type FieldRead } from './ocrFieldEvidence';

function padded(source: OffscreenCanvas, box: DraftRect, scale: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(Math.ceil(box.width * scale) + 24, Math.ceil(box.height * scale) + 24);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, box.x, box.y, box.width, box.height, 12, 12, box.width * scale, box.height * scale);
  return canvas;
}

async function recognize(worker: TesseractWorkerLike, canvas: OffscreenCanvas, mode: string): Promise<FieldRead | undefined> {
  await worker.setParameters?.({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: '' });
  const { data } = await worker.recognize(await canvas.convertToBlob({ type: 'image/png' }));
  const text = data.text?.normalize('NFC').replace(/\p{Cc}+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 300);
  const confidence = data.confidence ?? 0;
  if (!text || !/[\p{L}\p{N}]/u.test(text) || !Number.isFinite(confidence) || confidence < 45) return;
  return { text, confidence };
}

export async function rereadStructuredField(worker: TesseractWorkerLike, original: OffscreenCanvas, box: DraftRect,
  kind: 'cell' | 'choice',
): Promise<StructuredField> {
  const result: StructuredField = { box, evidence: { outcome: 'unread' } };
  const { width: w, height: h } = original;
  if (w < 3 || h < 4 || w * h > 2_000_000) return result;
  const ctx = original.getContext('2d')!;
  const pixels = ctx.getImageData(0, 0, w, h);
  const gray = new Uint8Array(w * h);
  const clean = new OffscreenCanvas(w, h);
  const bin = clean.getContext('2d')!;
  let left = w, right = 0, top = h, bottom = 0;
  let ink = 0;
  for (let j = 0; j < gray.length; j++) {
    const i = 4 * j;
    const value = (pixels.data[i] * 2 + pixels.data[i + 1] * 5 + pixels.data[i + 2]) >> 3;
    gray[j] = value;
    if (value < 159) {
      const x = j % w, y = Math.floor(j / w);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      ink++;
    } else pixels.data.fill(255, i, i + 3);
  }
  if (ink < 9 || right - left < 3 || bottom - top < 4 || ink > w * h * .62) return result;
  bin.putImageData(pixels, 0, 0);
  const at = { x: Math.max(0, left - 2), y: Math.max(0, top - 2) };
  const crop = { ...at, width: Math.min(w, right + 3) - at.x, height: Math.min(h, bottom + 3) - at.y };
  const scale = Math.min(2.25, Math.max(1, 48 / crop.height), Math.max(1, 1300 / crop.width));
  const line = crop.width > crop.height * (kind === 'choice' ? 1.65 : 2.8);
  const source = await recognize(worker, padded(original, crop, scale), kind === 'cell' ? '6' : line ? '7' : '11');
  const cleaned = await recognize(worker, padded(clean, crop, scale), kind === 'choice' && line ? '7' : '6');
  const compactNumber = /^[+−-]?\d{2,}[ ]*(?:[A-Za-z]{1,5})?$/u.test(source?.text || cleaned?.text || '');
  const center = compactNumber && new Uint8Array(crop.width * crop.height);
  if (center) for (let y = 0; y < crop.height; y++) {
    const start = (crop.y + y) * w + crop.x;
    center.set(gray.subarray(start, start + crop.width), y * crop.width);
  }
  const possiblePoint = !!center && hasPossibleMissingPoint(center, crop.width, crop.height);
  const evidence = compareFieldReads(source, cleaned, possiblePoint);
  return { box, evidence, ...(evidence.outcome === 'agreement' && source && cleaned
    ? { text: source.text, confidence: Math.min(source.confidence, cleaned.confidence) } : {}) };
}
