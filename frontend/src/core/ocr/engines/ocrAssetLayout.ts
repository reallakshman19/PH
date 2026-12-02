// Bump when any bundled engine or traineddata package version changes.
export const OCR_ASSET_DIRECTORY = 'ocr-assets/tesseract-7.0.0-core-7.0.0-models-1.0.0';
export const OCR_ENGINE_VERSION = '7.0.0';
export const OCR_CORE_VERSION = '7.0.0';
export const OCR_LANGUAGE_DATA_VERSION = '1.0.0';
export const OCR_WORKER_FILE = 'worker.min.js';

export const OCR_LANGUAGE_CODES = [
  'eng', 'deu', 'fra', 'spa', 'ita', 'por', 'rus', 'chi_sim', 'jpn', 'hin', 'ara',
] as const;

export const OCR_CORE_FILES = [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
] as const;
