# Check number (experimental preview only)

**Purpose:** compare one selected value and unit against its original pixels. Tesseract reads the padded source; PaddleOCR tries the same crop and a tightly trimmed copy. Only a distinct full number-and-unit reading that matches across both Paddle passes is shown. Equivalent, case-sensitive unit spellings may be normalized; missing signs, decimals and exponents are never inferred. Agreement is not verification. Fractions, equations, compound expressions, whole-page OCR and document content/export changes are out of scope.

## Preview build

Production builds do not enable this option or bundle the English recognizer. For local use, first prepare the public model with Python 3.12 (tested on Linux), from the repository root:

```sh
python -m pip install paddlepaddle==3.2.2 paddle2onnx==2.1.0 onnx==1.17.0 PyYAML==6.0.3
python frontend/scripts/prepare-numeric-ocr-preview.py /tmp/pdfhub/check-number.onnx
VITE_OCR_NUMERIC_PROTOTYPE=1 PDFHUB_NUMERIC_MODEL_PATH=/tmp/pdfhub/check-number.onnx pnpm -C frontend run build
pnpm -C frontend exec vite preview --host 127.0.0.1 --port 5173
```

The model file comes from [PaddlePaddle en_PP-OCRv5_mobile_rec](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec/tree/267c36e24c331595590fe7bd72bde2436fd286f2) (Apache-2.0; license bundled at `ocr-models/PADDLEOCR-LICENSE.txt`). It is converted to ONNX opset 14 using Paddle2ONNX 2.1.0 without post-conversion graph optimization and without changing weights. Both source files and exported ONNX are checked by SHA-256. The recognition worker uses the project's existing ONNX Runtime Web WASM distribution. The older Chinese model used for the answer grid is not modified or reused here.

Open the preview at `/Pdf-Hub/`. Open a scan and choose **Annotate → More → OCR Area**, select just the value and unit, choose **text**, then in the region inspector choose **Read region as → Check number (experimental)** and click **Check number**. The source crop and both readings appear side by side if space allows, with no Apply or Export control.

The document, crop and results stay in the tab. Only static assets are fetched, all from the app origin when needed. A locally served compiled folder needs no internet; an uncached hosted page still needs access to its hosting origin for a cold load. The preview is not an offline installation or a service-worker cache guarantee.

## Verification

Run `wp05-numeric-check.spec.ts` against the compiled preview with `WP05_NUMERIC_PREVIEW=1` and `PLAYWRIGHT_BASE_URL` set. It blocks third-party-origin requests, checks that model fetch is lazy, tests signs/decimals/units and a fraction, and checks the Writer conversion stays disabled. Exact-build Windows Chrome on additional real scans is a separate acceptance gate before shipping.

## Numeric review queue

After running Check number for each uncertain field, use **Add to numeric review queue**. Open the queue to compare each original crop with its readings. Choose a reading and move to the next field, or type a corrected value with its unit and record it. **Skip for now** keeps the field pending; **Remove** drops it from the queue. Agreement is not confirmation and no alternative appears without the same two-crop evidence.

Queue entries survive changing the selected OCR area within the active document revision. Changing the PDF or its revision, deleting/re-anchoring a region, or leaving the inspector that owns the queue can discard entries. The queue is temporary and bounded (32 fields / 16 MB of crops). Decisions do not change the source, project, Writer, or exports. Use a new Check number if a crop changes. If the optional second engine stalls, the local Tesseract result remains available on its own.
