import * as ort from 'onnxruntime-web/wasm';
import wasmAsset from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import wasmModule from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import {
  installNeuralWorker,
  type NeuralWorkerScope,
  type WorkerOrtModule,
  type WorkerModelConfiguration,
} from '../../../../vendor/paddle-q04c/worker/qualifiedWorker';

export function installPaddlePreviewWorker(config: WorkerModelConfiguration): void {
  const appBase = new URL(import.meta.env.BASE_URL, self.location.origin);

  installNeuralWorker(
    self as unknown as NeuralWorkerScope,
    ort as unknown as WorkerOrtModule,
    new URL('ocr-models/', appBase),
    new URL(wasmAsset, self.location.href),
    new URL(wasmModule, self.location.href),
    config,
  );
}
