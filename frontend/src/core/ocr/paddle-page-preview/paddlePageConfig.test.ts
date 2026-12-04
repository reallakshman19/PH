import { describe, expect, it } from 'vitest';
import { detectorDimensions } from '../../../../vendor/paddle-q04c/detection/dbDetector';
import { needsCompactPaddlePageDetector, paddleCropConfig, paddlePageConfig } from './paddlePageConfig';

describe('PaddleOCR detector input budgets', () => {
  it('admits a square crop within the pinned tensor budget', () => {
    const crop = { width: 195, height: 195 };
    expect(detectorDimensions(crop, paddleCropConfig.pipeline.detector)).toEqual({ width: 768, height: 768 });
    expect(paddleCropConfig.pipeline.detector.image.maxElements).toBe(paddlePageConfig.pipeline.detector.image.maxElements);
    expect(paddleCropConfig.pipeline.limits.maxPixels).toBe(4_000_000);
  });

  it('retains benchmark page detector dimensions for the full-page route', () => {
    const page = { width: 1950, height: 3000 };
    expect(needsCompactPaddlePageDetector(page)).toBe(false);
    expect(detectorDimensions(page, paddlePageConfig.pipeline.detector))
      .toEqual({ width: 640, height: 960 });
  });

  it.each([
    { name: 'portrait A4', page: { width: 1190, height: 1684 }, expected: { width: 544, height: 768 } },
    { name: 'portrait Letter', page: { width: 1224, height: 1584 }, expected: { width: 608, height: 768 } },
    { name: 'landscape Letter', page: { width: 1584, height: 1224 }, expected: { width: 768, height: 608 } },
    { name: 'a square scan', page: { width: 1400, height: 1400 }, expected: { width: 768, height: 768 } },
  ])('admits $name with the compact detector profile', ({ page, expected }) => {
    expect(() => detectorDimensions(page, paddlePageConfig.pipeline.detector)).toThrow('DB_INPUT_TENSOR_BUDGET');
    expect(needsCompactPaddlePageDetector(page)).toBe(true);
    expect(detectorDimensions(page, paddleCropConfig.pipeline.detector)).toEqual(expected);
  });

  it('switches profiles at the first aspect ratio that rounds above the standard budget', () => {
    expect(needsCompactPaddlePageDetector({ width: 1366, height: 2000 })).toBe(false);
    expect(needsCompactPaddlePageDetector({ width: 1367, height: 2000 })).toBe(true);
  });

  it('rejects invalid raster dimensions', () => {
    expect(() => needsCompactPaddlePageDetector({ width: 0, height: 100 })).toThrow('DB_INPUT_SIZE_INVALID');
  });
});
