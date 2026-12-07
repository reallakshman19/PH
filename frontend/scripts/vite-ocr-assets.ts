import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';
import {
  OCR_ASSET_DIRECTORY,
  OCR_CORE_FILES,
  OCR_CORE_VERSION,
  OCR_ENGINE_VERSION,
  OCR_LANGUAGE_CODES,
  OCR_LANGUAGE_DATA_VERSION,
  OCR_WORKER_FILE,
} from '../src/core/ocr/engines/ocrAssetLayout';

const require = createRequire(import.meta.url);

function packageRoot(name: string, expectedVersion: string): string {
  const filename = require.resolve(`${name}/package.json`);
  const { version } = JSON.parse(readFileSync(filename, 'utf8')) as { version?: string };
  if (version !== expectedVersion) {
    throw new Error(`Bundled OCR assets: expected ${name}@${expectedVersion}, found ${version}. Update the asset layout and cache version together.`);
  }
  return dirname(filename);
}

function assetFiles(): Map<string, string> {
  const tesseract = packageRoot('tesseract.js', OCR_ENGINE_VERSION);
  const core = packageRoot('tesseract.js-core', OCR_CORE_VERSION);
  const files = new Map([
    [OCR_WORKER_FILE, join(tesseract, 'dist', OCR_WORKER_FILE)],
    [`${OCR_WORKER_FILE}.LICENSE.txt`, join(tesseract, 'dist', `${OCR_WORKER_FILE}.LICENSE.txt`)],
    ['tesseract-LICENSE', join(tesseract, 'LICENSE.md')],
    ['core-LICENSE', join(core, 'LICENSE')],
    ['traineddata-LICENSE', join(tesseract, 'LICENSE.md')],
    ...OCR_CORE_FILES.map((name) => [`core/${name}`, join(core, name)] as const),
  ]);
  for (const code of OCR_LANGUAGE_CODES) {
    const model = packageRoot(`@tesseract.js-data/${code}`, OCR_LANGUAGE_DATA_VERSION);
    files.set(`lang/${code}.traineddata.gz`, join(model, '4.0.0_best_int', `${code}.traineddata.gz`));
  }
  return files;
}

export function bundledOcrAssets(): Plugin {
  return {
    name: 'pdfhub-bundled-ocr-assets',
    configureServer(server) {
      // Vitest's server only needs the application code and test doubles.
      if (server.config.mode === 'test') return;
      const files = assetFiles();
      const prefix = `${server.config.base}${OCR_ASSET_DIRECTORY}/`;
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split('?')[0];
        if (!pathname?.startsWith(prefix)) return next();
        const name = pathname.slice(prefix.length);
        const file = files.get(name);
        if (!file) {
          res.statusCode = 404;
          return res.end('Unknown OCR asset');
        }
        res.setHeader('Content-Type', name.endsWith('.js')
          ? 'text/javascript; charset=utf-8'
          : name.endsWith('.gz') ? 'application/gzip' : 'text/plain; charset=utf-8');
        if (req.method === 'HEAD') return res.end();
        createReadStream(file).on('error', () => {
          if (!res.headersSent) res.statusCode = 500;
          res.end();
        }).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of assetFiles()) {
        this.emitFile({
          type: 'asset',
          fileName: `${OCR_ASSET_DIRECTORY}/${name}`,
          // The distributed worker ends in a source-map pointer; the map is not shipped.
          // Remove only that trailing debug directive, not the worker or its license.
          source: name === OCR_WORKER_FILE
            ? readFileSync(file, 'utf8').replace(/(?:\r?\n)\/\/[#@] sourceMappingURL=[^\r\n]*(?:\r?\n)?$/, '\n')
            : readFileSync(file),
        });
      }
      this.emitFile({
        type: 'asset',
        fileName: `${OCR_ASSET_DIRECTORY}/NOTICE.txt`,
        source: [
          `Tesseract.js ${OCR_ENGINE_VERSION}: https://github.com/naptha/tesseract.js`,
          `Tesseract.js-core ${OCR_CORE_VERSION}: https://github.com/naptha/tesseract.js-core`,
          `Language data: @tesseract.js-data packages ${OCR_LANGUAGE_DATA_VERSION}, 4.0.0_best_int directory.`,
          'Upstream integerized models: https://github.com/naptha/tessdata',
          'Source models (Apache-2.0): https://github.com/tesseract-ocr/tessdata_best',
          'DocPlane republishes the pinned OCR assets; only the worker source-map trailer is removed.',
          '',
        ].join('\n'),
      });
    },
  };
}
