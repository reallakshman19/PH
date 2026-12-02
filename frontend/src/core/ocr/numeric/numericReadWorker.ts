import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { createDefaultTesseractWorker } from '../engines/tesseractJsEngine';
import { OCR_ASSET_DIRECTORY } from '../engines/ocrAssetLayout';
import { compareNumericReads, NUMERIC_ASSET_DIRECTORY, NUMERIC_MODEL_FILE } from './numericRead';
import vocabulary from './numericVocabulary.json';

const INPUT_HEIGHT = 48;
const CTC_ALPHABET = ['', ...vocabulary, ' '];

function whiteCanvas(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This browser cannot prepare the selected crop.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

function crops(bitmap: ImageBitmap): [OffscreenCanvas, OffscreenCanvas] | undefined {
  const { width, height } = bitmap;
  if (width < 12 || height < 10 || width * height > 1_000_000 || width / height > 32) return;
  const fixed = whiteCanvas(width + 16, height + 16);
  fixed.ctx.drawImage(bitmap, 8, 8);
  const { data } = fixed.ctx.getImageData(8, 8, width, height);
  let left = width, right = -1, top = height, bottom = -1;
  let count = 0;
  for (let j = 0; j < width * height; j++) {
    const i = 4 * j;
    if ((data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) >= 165_000) continue;
    const x = j % width, y = Math.floor(j / width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    count++;
  }
  if (count < 10 || count > width * height * 0.6 || right - left < 6 || bottom - top < 5) return;
  left = Math.max(0, left - 2); top = Math.max(0, top - 2);
  const w = Math.min(width, right + 3) - left, h = Math.min(height, bottom + 3) - top;
  const pad = Math.max(2, Math.round(h * 0.1));
  const tight = whiteCanvas(w + pad * 2, h + pad * 2);
  tight.ctx.drawImage(bitmap, left, top, w, h, pad, pad, w, h);
  return [fixed.canvas, tight.canvas];
}

async function readPaddle(session: InferenceSession, crop: OffscreenCanvas): Promise<string> {
  const visibleWidth = Math.ceil(INPUT_HEIGHT * crop.width / crop.height);
  if (visibleWidth > 1_600) return '';
  const width = Math.max(320, visibleWidth);
  const resized = whiteCanvas(visibleWidth, INPUT_HEIGHT);
  resized.ctx.drawImage(crop, 0, 0, visibleWidth, INPUT_HEIGHT);
  const rgba = resized.ctx.getImageData(0, 0, visibleWidth, INPUT_HEIGHT).data;
  const plane = width * INPUT_HEIGHT;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < INPUT_HEIGHT; y++) {
    for (let x = 0; x < visibleWidth; x++) {
      const offset = 4 * (y * visibleWidth + x);
      for (let ch = 0; ch < 3; ch++) input[ch * plane + y * width + x] = rgba[offset + 2 - ch] / 127.5 - 1;
    }
  }
  const tensor = new Tensor('float32', input, [1, 3, INPUT_HEIGHT, width]);
  let out: Tensor | undefined;
  try {
    out = (await session.run({ [session.inputNames[0]]: tensor }))[session.outputNames[0]];
    const [batch, steps, classes] = out.dims;
    const logits = out.data;
    if (batch !== 1 || classes !== CTC_ALPHABET.length || !(logits instanceof Float32Array)) {
      throw new Error('Numeric model output does not match its vocabulary.');
    }
    let value = '', prev = 0;
    for (let t = 0; t < steps; t++) {
      const offset = t * classes;
      let best = 0;
      for (let k = 1; k < classes; k++) if (logits[offset + k] > logits[offset + best]) best = k;
      if (best && best !== prev) value += CTC_ALPHABET[best];
      prev = best;
    }
    return value.trim();
  } finally {
    out?.dispose();
    tensor.dispose();
  }
}

async function paddleBoth(fixed: OffscreenCanvas, tight: OffscreenCanvas): Promise<[string, string]> {
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = {
    wasm: new URL(wasmUrl, self.location.href).href,
    mjs: new URL(wasmModuleUrl, self.location.href).href,
  };
  const appRoot = import.meta.env.BASE_URL.startsWith('.')
    ? new URL('../', self.location.href) : new URL(import.meta.env.BASE_URL, self.location.href);
  const modelUrl = new URL(`${OCR_ASSET_DIRECTORY}/${NUMERIC_ASSET_DIRECTORY}/${NUMERIC_MODEL_FILE}`, appRoot);
  if (modelUrl.origin !== self.location.origin) throw new Error('Numeric assets must be hosted with PDF Hub.');
  const response = await fetch(modelUrl, { mode: 'same-origin', redirect: 'error' });
  if (!response.ok) throw new Error('The bundled numeric model is missing.');
  const session = await InferenceSession.create(await response.arrayBuffer(), { executionProviders: ['wasm'] });
  try {
    return [await readPaddle(session, fixed), await readPaddle(session, tight)];
  } finally {
    await session.release();
  }
}

async function tesseractLine(source: OffscreenCanvas): Promise<string> {
  const worker = await createDefaultTesseractWorker('eng');
  try {
    await worker.setParameters?.({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '' });
    const result = await worker.recognize(await source.convertToBlob({ type: 'image/png' }));
    return result.data.text ?? '';
  } finally {
    await worker.terminate();
  }
}

self.onmessage = async ({ data }: MessageEvent<Uint8Array<ArrayBuffer>>) => {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }));
    const prepared = crops(bitmap);
    if (!prepared) {
      self.postMessage({ failure: 'Select one short value and its unit, not a whole row or page.' });
      return;
    }
    const [baseline, paddle] = await Promise.allSettled([tesseractLine(prepared[0]), paddleBoth(...prepared)]);
    if (baseline.status === 'rejected') {
      self.postMessage({ failure: 'Tesseract could not read the crop. Reload the preview or retry.' });
      return;
    }
    const reads = paddle.status === 'fulfilled' ? paddle.value : [null, null];
    self.postMessage({ review: compareNumericReads(baseline.value, reads[0], reads[1]) });
  } catch {
    self.postMessage({ failure: 'The selected crop could not be processed for numeric review.' });
  } finally {
    bitmap?.close();
  }
};
