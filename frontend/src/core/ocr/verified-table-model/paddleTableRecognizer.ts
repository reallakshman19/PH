import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import assets from './paddleTableAssets.json';
import { decodeTableCtc } from './paddleTableCtc';

const INPUT_HEIGHT = 48;
const MIN_INPUT_WIDTH = 320;
const MAX_INPUT_WIDTH = 1600;
const VOCABULARY_SIZE = 18708;

interface LoadedRecognizer {
  session: InferenceSession;
  alphabet: string[];
}

let loading: Promise<LoadedRecognizer> | undefined;

function resolveSameOrigin(url: string, base: URL): URL {
  const resolved = new URL(url, base);
  if (resolved.origin !== self.location.origin) {
    throw new Error('PaddleOCR assets must be hosted with DocPlane.');
  }
  return resolved;
}

function modelAssetRoot(): URL {
  const workerUrl = new URL(self.location.href);
  const appRoot = resolveSameOrigin(
    import.meta.env.BASE_URL.startsWith('.') ? '../' : import.meta.env.BASE_URL,
    workerUrl,
  );
  return resolveSameOrigin(assets.directory + '/', appRoot);
}

async function fetchVerified(
  entry: { file: string; bytes: number; sha256: string },
  root: URL,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(resolveSameOrigin(entry.file, root), {
    mode: 'same-origin',
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error('The optional PaddleOCR model assets are unavailable.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== entry.bytes) throw new Error('PaddleOCR asset length does not match its manifest.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (sha256 !== entry.sha256) throw new Error('PaddleOCR asset digest does not match its manifest.');
  signal?.throwIfAborted();
  return bytes;
}

async function loadRecognizer(signal?: AbortSignal): Promise<LoadedRecognizer> {
  const root = modelAssetRoot();
  const [model, vocabulary] = await Promise.all([
    fetchVerified(assets.model, root, signal),
    fetchVerified(assets.vocabulary, root, signal),
  ]);
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(vocabulary)
    .replace(/\r?\n$/, '').split(/\r?\n/);
  if (entries.length !== VOCABULARY_SIZE || entries.some((token) => !token || token === ' ')) {
    throw new Error('PaddleOCR vocabulary does not match PP-OCRv6 Small.');
  }
  const workerUrl = new URL(self.location.href);
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = {
    wasm: resolveSameOrigin(wasmUrl, workerUrl).href,
    mjs: resolveSameOrigin(wasmModuleUrl, workerUrl).href,
  };
  return {
    session: await InferenceSession.create(model, { executionProviders: ['wasm'] }),
    alphabet: ['', ...entries, ' '],
  };
}

function prepareTableCell(source: OffscreenCanvas): Tensor {
  if (source.width === 0 || source.height === 0) throw new Error('Cannot read an empty table crop.');
  const visibleWidth = Math.ceil(INPUT_HEIGHT * source.width / source.height);
  if (visibleWidth > MAX_INPUT_WIDTH) throw new Error('This cell is too wide for the PaddleOCR comparison.');
  const width = Math.max(MIN_INPUT_WIDTH, visibleWidth);
  const resized = new OffscreenCanvas(visibleWidth, INPUT_HEIGHT);
  const context = resized.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot prepare the table crop for PaddleOCR.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, visibleWidth, INPUT_HEIGHT);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, visibleWidth, INPUT_HEIGHT);

  const rgba = context.getImageData(0, 0, visibleWidth, INPUT_HEIGHT).data;
  const plane = width * INPUT_HEIGHT;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < INPUT_HEIGHT; y++) {
    for (let x = 0; x < visibleWidth; x++) {
      const pixel = 4 * (y * visibleWidth + x);
      const position = y * width + x;
      input[position] = rgba[pixel + 2] / 127.5 - 1;
      input[plane + position] = rgba[pixel + 1] / 127.5 - 1;
      input[2 * plane + position] = rgba[pixel] / 127.5 - 1;
    }
  }
  return new Tensor('float32', input, [1, 3, INPUT_HEIGHT, width]);
}

/** Compare one already rectified cell in the worker that owns the OCR run. */
export async function recognizePaddleTableCell(
  source: OffscreenCanvas,
  signal?: AbortSignal,
): Promise<string | null> {
  signal?.throwIfAborted();
  loading ??= loadRecognizer(signal).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  const { session, alphabet } = await loading;
  signal?.throwIfAborted();
  const input = prepareTableCell(source);
  try {
    const outputs = await session.run({ [session.inputNames[0]]: input });
    try {
      signal?.throwIfAborted();
      const output = outputs[session.outputNames[0]];
      if (!output || !(output.data instanceof Float32Array)) {
        throw new Error('PaddleOCR did not return its expected recognition tensor.');
      }
      return decodeTableCtc(output.data, output.dims, alphabet);
    } finally {
      for (const output of Object.values(outputs)) output.dispose();
    }
  } finally {
    input.dispose();
  }
}
