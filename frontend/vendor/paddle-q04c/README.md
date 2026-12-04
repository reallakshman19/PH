# Q04-C PaddleOCR preview

From the repository root, run `pnpm --dir frontend exec vite` with `VITE_APP_MODE=preview` and open a scanned PDF. In the OCR panel, choose **Preview page with PaddleOCR** to read the current page. The preview is local to the open panel. Regular OCR continues through the existing Tesseract, native-text, project and export paths.

The vendored JavaScript and type declarations are the runtime dependency closure of the frozen `PDF_Hub_Q04C_Geometry_Core.zip` (SHA-256 `73fa523ae4e1923f6db309055f63ea23bf1fc24b829db69d040f97a1932d4bd2`). The application has a stricter TypeScript syntax setting, so TypeScript 5.8.3 emitted ES modules and declarations from the frozen source without edits. Reproduce from the extracted core's `frontend/src/core/ocr/paddle-ocr` directory:

```sh
tsc --target es2023 --module esnext --moduleResolution bundler --strict --skipLibCheck --declaration --rootDir . --outDir <app>/frontend/vendor/paddle-q04c worker/qualifiedWorker.ts worker/workerClient.ts integration/reviewEngine.ts
```

The adapter uses the B05 detector sizing, strip and illumination settings with a four-million-pixel raster limit. Models and ONNX Runtime Web are lazy-loaded from the app origin after the user starts a preview. The review gate remains `BLOCKED_UNQUALIFIED`. Keep experimental results outside the OCR store until reading order, browser resource budgets and export have separate evidence.
