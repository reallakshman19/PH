# PaddleOCR PP-OCRv5 mobile recognition

PaddlePaddle publishes PP-OCRv5 mobile recognition under the [Apache License 2.0](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx). The license text is in `PADDLEOCR-LICENSE.txt`.

The unmodified ONNX model comes from [RapidOCR v3.10.0](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx). Its SHA-256 is `5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5`. The accompanying JSON contains the model's embedded recognition vocabulary in its original order.

## Q04-C page preview

The opt-in page preview also uses the PP-OCRv5 mobile detector and PP-LCNet x1.0 text-line orientation model from the verified Q01 benchmark assets. The models are kept byte-for-byte with the PaddleOCR Apache License 2.0 above.

| Asset | SHA-256 |
|---|---|
| [`ppocr-v5-mobile-det.onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/tree/df0bd9dee2bc627e80a2a1798ccab35a332e22d6) | `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d` |
| [`pp-lcnet-x1-0-textline-ori.onnx`](https://huggingface.co/PaddlePaddle/PP-LCNet_x1_0_textline_ori_onnx/tree/ab0a240368421324ba1a1c35320e385ec324aefb) | `38aa97cd4be591e0ad304e659f07ba30d946f27a63315433f6659c69c8778345` |
