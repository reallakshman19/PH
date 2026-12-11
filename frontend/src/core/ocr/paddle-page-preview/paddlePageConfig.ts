import { detectorDimensions } from '../../../../vendor/paddle-q04c/detection/dbDetector';
import type { WorkerModelConfiguration } from '../../../../vendor/paddle-q04c/worker/qualifiedWorker';

// Review manifest and Q04-C detector/illumination settings. Retain the 4 MP admission limit.
export const paddlePageConfig = {
  "maxAssetBytes": 33554432,
  "models": [
    {
      "id": "ppocr-v5-mobile-det",
      "asset": {
        "file": "ppocr-v5-mobile-det.onnx",
        "bytes": 4826518,
        "sha256": "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d"
      },
      "input": {
        "name": "x",
        "dimensions": [
          1,
          3,
          null,
          null
        ],
        "maxElements": 4000000
      },
      "output": {
        "name": "fetch_name_0",
        "dimensions": [
          1,
          1,
          null,
          null
        ],
        "maxElements": 1500000
      }
    },
    {
      "id": "ppocr-v5-mobile-rec",
      "asset": {
        "file": "ppocr-v5-mobile-rec.onnx",
        "bytes": 16631306,
        "sha256": "5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5"
      },
      "input": {
        "name": "x",
        "dimensions": [
          1,
          3,
          48,
          null
        ],
        "maxElements": 1000000
      },
      "output": {
        "name": "fetch_name_0",
        "dimensions": [
          1,
          null,
          18385
        ],
        "maxElements": 20000000
      }
    },
    {
      "id": "pp-lcnet-x1-0-textline-ori",
      "asset": {
        "file": "pp-lcnet-x1-0-textline-ori.onnx",
        "bytes": 6777816,
        "sha256": "38aa97cd4be591e0ad304e659f07ba30d946f27a63315433f6659c69c8778345"
      },
      "input": {
        "name": "x",
        "dimensions": [
          1,
          3,
          80,
          160
        ],
        "maxElements": 38400
      },
      "output": {
        "name": "fetch_name_0",
        "dimensions": [
          1,
          2
        ],
        "maxElements": 2
      }
    }
  ],
  "vocabulary": {
    "asset": {
      "file": "ppocr-v5-mobile-rec-vocabulary.json",
      "bytes": 129163,
      "sha256": "c9007c1e471102735d65ed5e6bf2c197f4c3b926f7005c61143ac9c37c25adce"
    },
    "format": "json-array",
    "classes": 18385,
    "blankIndex": 0,
    "spaceIndex": 18384,
    "domain": "probabilities"
  },
  "pipeline": {
    "detector": {
      "modelId": "ppocr-v5-mobile-det",
      "width": 640,
      "height": 960,
      "image": {
        "name": "x",
        "channelOrder": "BGR",
        "scale": 0.00392156862745098,
        "mean": [
          0.485,
          0.456,
          0.406
        ],
        "std": [
          0.229,
          0.224,
          0.225
        ],
        "pad": [
          0,
          0,
          0
        ],
        "maxElements": 1843200
      },
      "policy": {
        "threshold": 0.3,
        "boxThreshold": 0.6,
        "unclipRatio": 1.5,
        "minSide": 3,
        "maxPixels": 1000000,
        "maxComponents": 15000,
        "maxHullVertices": 2000,
        "maxBoundaryPoints": 200000,
        "maxDetections": 1000
      },
      "sizing": {
        "longSide": 960,
        "stride": 32
      },
      "stripPolicy": {
        "minAspect": 6,
        "maxThicknessRatio": 3,
        "maxCenterStep": 3,
        "paddingRatio": 0.65,
        "maxEndPadding": 3,
        "maxColumns": 50000,
        "maxPairChecks": 3000000
      }
    },
    "recognizer": {
      "modelId": "ppocr-v5-mobile-rec",
      "height": 48,
      "minWidth": 8,
      "maxWidth": 3200,
      "maxCropPixels": 2000000,
      "image": {
        "name": "x",
        "channelOrder": "BGR",
        "scale": 0.00392156862745098,
        "mean": [
          0.5,
          0.5,
          0.5
        ],
        "std": [
          0.5,
          0.5,
          0.5
        ],
        "pad": [
          0,
          0,
          0
        ],
        "maxElements": 460800
      },
      "orientation": {
        "modelId": "pp-lcnet-x1-0-textline-ori",
        "width": 160,
        "height": 80,
        "flipIndex": 1,
        "threshold": 0.9,
        "domain": "probabilities",
        "image": {
          "name": "x",
          "channelOrder": "BGR",
          "scale": 0.00392156862745098,
          "mean": [
            0.485,
            0.456,
            0.406
          ],
          "std": [
            0.229,
            0.224,
            0.225
          ],
          "pad": [
            0,
            0,
            0
          ],
          "maxElements": 38400
        }
      }
    },
    "limits": {
      "maxPixels": 4000000,
      "maxEncodedBytes": 16777216,
      "maxDetections": 1000,
      "timeoutMs": 300000
    },
    "illumination": {
      "tileSize": 64,
      "maxGain": 2,
      "strength": 0.75
    }
  }
} as const satisfies WorkerModelConfiguration;

// This stride-aligned setting fits wide pages and square crops within the pinned detector tensor budget.
export const paddleCropConfig = {
  ...paddlePageConfig,
  pipeline: {
    ...paddlePageConfig.pipeline,
    detector: {
      ...paddlePageConfig.pipeline.detector,
      sizing: { ...paddlePageConfig.pipeline.detector.sizing, longSide: 768 },
    },
  },
} as const satisfies WorkerModelConfiguration;

/** Choose the compact profile when the standard page dimensions exceed its tensor budget. */
export function needsCompactPaddlePageDetector(frame: { width: number; height: number }): boolean {
  try {
    detectorDimensions(frame, paddlePageConfig.pipeline.detector);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'DB_INPUT_TENSOR_BUDGET') throw error;
    detectorDimensions(frame, paddleCropConfig.pipeline.detector);
    return true;
  }
}

/** Opt-in user-selected word region: bypass DB text localization only, not the recognizer. */
export const paddleSelectedWordConfig = {
 ...paddleCropConfig,
 pipeline:{...paddleCropConfig.pipeline,selectedWordCrop:true},
} as const satisfies WorkerModelConfiguration;
