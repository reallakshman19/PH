# Optional PaddleOCR table comparison

From the repository root, prepare the optional browser assets before starting Vite or building a preview.

```powershell
node frontend/src/core/ocr/verified-table-model/preparePaddleTableAssets.mjs
```

The script verifies the committed SHA-256 and byte count for the published ONNX model, its recognition vocabulary, and the Apache-2.0 license. It writes generated files to `frontend/public/ocr-models/verified-table-v6-small-b8f84f0/` for Vite to serve or copy into the build. The model is about 21 MB. A normal checkout and build can run Tesseract without these generated files.

DocPlane fetches the model and vocabulary on demand from its own origin. The recognition worker checks their SHA-256 digests before creating an ONNX Runtime Web WASM session. The model processes the table worker's prepared cell image locally. Its result is a comparison suggestion. Missing assets and inference failures are reported separately from a successful blank read.

The ONNX model comes from the pinned [PaddlePaddle release](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/b8f84f0b80c529de40b4fbb3544b84fa7233a513). The [v3.7.0 vocabulary](https://github.com/PaddlePaddle/PaddleOCR/blob/v3.7.0/ppocr/utils/dict/ppocrv6_dict.txt) matches the model release's CTC metadata in order and contents. The browser adapter adds the CTC blank and final space tokens, making 18,710 output classes.
