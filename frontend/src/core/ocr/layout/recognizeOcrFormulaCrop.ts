import { raceWithAbort, throwIfAborted } from '../../cancellation/operationCancellation';
import { createDefaultTesseractWorker } from '../engines/tesseractJsEngine';
import { encodeFormulaStrip, formulaInkMask, planFormulaFraction, type FormulaInk } from './ocrFormulaLayout';

export async function recognizeOcrFormulaCrop(bytes: Uint8Array, abort?: AbortSignal): Promise<string | undefined> {
  const deadline = AbortSignal.timeout(45_000);
  const signal = abort ? AbortSignal.any([abort, deadline]) : deadline;
  const image = new Blob([Uint8Array.from(bytes)], { type: 'image/png' });
  const bitmap = await raceWithAbort(createImageBitmap(image), signal, 'decode equation crop');
  let mask: Uint8Array, width: number, height: number;
  try {
    const resize = Math.min(3, 520 / Math.max(bitmap.width, bitmap.height));
    width = Math.max(1, Math.floor(bitmap.width * resize));
    height = Math.max(1, Math.floor(bitmap.height * resize));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    mask = formulaInkMask(context.getImageData(0, 0, width, height).data);
  } finally {
    bitmap.close();
  }

  const layout = planFormulaFraction(mask, width, height);
  if (!layout) return;
  const startup = createDefaultTesseractWorker('eng');
  const worker = await raceWithAbort(startup, signal, 'start equation OCR worker', () => {
    void startup.then((late) => late.terminate()).catch(() => undefined);
  });
  try {
    await raceWithAbort(worker.setParameters?.({
      tessedit_pageseg_mode: '7',
      tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    }) ?? Promise.resolve(), signal, 'configure equation OCR worker');
    const read = async (glyphs: FormulaInk[]) => {
      throwIfAborted(signal, 'recognize an equation strip');
      const canvas = document.createElement('canvas');
      const left = Math.min(...glyphs.map(g => g.left)), top = Math.min(...glyphs.map(g => g.top));
      const right = Math.max(...glyphs.map(g => g.right)), bottom = Math.max(...glyphs.map(g => g.bottom));
      const pad = 14, scale = Math.min(3, Math.max(1, Math.ceil(55 / (bottom - top))));
      canvas.width = (right - left) * scale + pad * 2;
      canvas.height = (bottom - top) * scale + pad * 2;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000';
      for (let dy = top; dy < bottom; dy += 1) {
        for (let dx = left; dx < right; dx += 1) {
          if (mask[dy * width + dx]) ctx.fillRect(pad + (dx - left) * scale, pad + (dy - top) * scale, scale, scale);
        }
      }
      const encoded = await raceWithAbort(new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png')), signal, 'encode equation strip');
      if (!encoded) return undefined;
      for (const mode of glyphs.length === 1 ? ['10', '7'] : ['7', '8']) {
        await raceWithAbort(worker.setParameters?.({ tessedit_pageseg_mode: mode }) ?? Promise.resolve(), signal, 'select equation strip segmentation');
        const { data } = await raceWithAbort(worker.recognize(encoded), signal, 'recognize an equation strip');
        const value = (data.confidence ?? 0) >= 55 ? encodeFormulaStrip(glyphs, data.text ?? '') : undefined;
        if (value) return value;
        // A single V-shaped glyph sometimes returns both cases from the line
        // recognizer. Collapse only if the ink supports one converging glyph.
        if (glyphs.length === 1 && (data.confidence ?? 0) >= 55
          && /^[vV]{2}$/.test((data.text ?? '').trim())
          && isSingleVGlyph(mask, width, glyphs[0])) return 'V';
      }
      return undefined;
    };
    const numerator = await read(layout.numerator);
    const denominator = await read(layout.denominator);
    if (!numerator || !denominator) return;
    let prefix = '';
    if (layout.leftOperand) {
      let variable = await read([layout.leftOperand]);
      if (!variable || !/^[a-zA-Z]$/.test(variable)) return;
      // For v/V, OCR on an isolated symbol often loses case. Compare it with
      // the capitals on the same printed equation rather than the topic.
      if (variable === 'V') {
        const tallest = Math.max(...[...layout.numerator, ...layout.denominator].map((g) => g.bottom - g.top));
        const ratio = (layout.leftOperand.bottom - layout.leftOperand.top) / tallest;
        if (ratio >= .58 && ratio <= .77) variable = 'v';
      }
      prefix = variable + '=';
    }
    const fraction = '\\frac{' + numerator + '}{' + denominator + '}';
    return prefix + (layout.radical ? '\\sqrt{' + fraction + '}' : fraction);
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

function isSingleVGlyph(mask: Uint8Array, width: number, glyph: FormulaInk): boolean {
  const { left, top, right, bottom } = glyph;
  const w = right - left, h = bottom - top;
  if (w / h < .53 || w / h > 1.18) return false;
  const topLeft = hasInk(left, top, left + w * .32, top + h * .25);
  const topRight = hasInk(right - w * .32, top, right, top + h * .25);
  const bottomMiddle = hasInk(left + w * .30, bottom - h * .18, right - w * .30, bottom);
  return topLeft && topRight && bottomMiddle
    && !hasInk(left, bottom - h * .16, left + w * .16, bottom)
    && !hasInk(right - w * .16, bottom - h * .16, right, bottom);
  function hasInk(x0: number, y0: number, x1: number, y1: number) {
    for (let y = Math.ceil(y0); y < y1; y += 1) {
      for (let x = Math.ceil(x0); x < x1; x += 1) if (mask[y * width + x]) return true;
    }
    return false;
  }
}
