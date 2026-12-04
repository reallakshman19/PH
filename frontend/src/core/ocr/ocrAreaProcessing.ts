import type { OcrExecutionPolicy } from './ocrExecutionPolicy';
import type { OcrProfile, OcrProfileId } from './ocrProfiles';
import type { OcrRegion, OcrRegionImageCleanup } from './ocrRegionModel';
import type { OcrPreprocessingMode, OcrPreprocessingOptions } from './preprocessing/ocrImagePreprocessor';
import { inferOcrRegionProfileId } from './ocrRegionRunner';
import { getOcrRegionRasterScale } from './ocrRegionRasterBridge';
import { VERIFIED_TABLE_MAX_PIXELS } from './verified-table/verifiedTableTypes';

export const OCR_AREA_CLEANUP_LABELS: Record<OcrPreprocessingMode, string> = {
  none: 'Original pixels',
  contrast: 'Contrast stretch',
  sauvola: 'Adaptive threshold',
  'unsharp-sauvola': 'Sharpen and adaptive threshold',
};

export const OCR_AREA_CLEANUP_CHOICES: Record<OcrRegionImageCleanup, string> = {
  'page-settings': 'Use page processing settings',
  faint: 'Faint scan',
  ...OCR_AREA_CLEANUP_LABELS,
};

const ORIGINAL_PIXELS = { mode: 'none' } as const;
const FAINT_CLEANUP = { mode: 'sauvola', sauvolaWindowRadius: 35, contrastLowPercentile: 0.002 } as const;

export type OcrRecognitionSettings = Partial<Pick<OcrProfile,
  'multiPass' | 'domainLexicon' | 'preserveInterwordSpaces' | 'languageHints'>>;

export interface OcrAreaRasterSettings {
  scale: number;
  maxCanvasPixels: number;
  preprocessing: OcrPreprocessingOptions;
}

export function planOcrPage(policy: OcrExecutionPolicy) {
  const { multiPass, domainLexicon, preserveInterwordSpaces, languageHints } = policy;
  const recognition: OcrRecognitionSettings = { multiPass, domainLexicon, preserveInterwordSpaces, languageHints: languageHints?.slice() };
  return {
    raster: {
      scale: policy.rasterScale,
      maxCanvasPixels: policy.maxCanvasPixels,
      preprocessing: policy.preprocessing ? { ...policy.preprocessing } : ORIGINAL_PIXELS,
    } satisfies OcrAreaRasterSettings,
    recognition,
  };
}

export function planOcrArea(region: OcrRegion, policy: OcrExecutionPolicy, pageProfileId: OcrProfileId) {
  const pagePlan = planOcrPage(policy);
  const isEquation = region.exportMark === 'equation';
  const cleanup = region.imageCleanup;
  const usePageSettings = cleanup === 'page-settings';
  const faint = cleanup === 'faint';
  const originalByDefault = isEquation || region.mode === 'table' || region.exportMark === 'figure';
  const maxCanvasPixels = faint ? Math.min(pagePlan.raster.maxCanvasPixels, 4_000_000) : pagePlan.raster.maxCanvasPixels;
  const preprocessing: OcrPreprocessingOptions = faint ? isEquation ? { mode: 'contrast' } : FAINT_CLEANUP
    : cleanup && cleanup !== 'page-settings' ? { mode: cleanup }
      : !usePageSettings && originalByDefault ? ORIGINAL_PIXELS : pagePlan.raster.preprocessing;
  const raster: OcrAreaRasterSettings = {
    scale: usePageSettings ? pagePlan.raster.scale
      : getOcrRegionRasterScale(region, maxCanvasPixels, Math.max(pagePlan.raster.scale, faint ? 5 : 300 / 72)),
    maxCanvasPixels,
    preprocessing,
  };
  const profileId = usePageSettings ? pageProfileId : faint && !isEquation && region.mode === 'text'
    ? 'low-quality-scan' : inferOcrRegionProfileId(region);
  const recognition: OcrRecognitionSettings = isEquation && !usePageSettings
    ? { ...pagePlan.recognition, multiPass: true, domainLexicon: 'none' }
    : region.mode === 'metadata' && !usePageSettings
      ? { ...pagePlan.recognition, multiPass: true, domainLexicon: 'engineering' }
      : faint ? { ...pagePlan.recognition, multiPass: true } : pagePlan.recognition;
  return { raster, profileId, recognition };
}

export function planRuledTableArea(region: OcrRegion, policy: OcrExecutionPolicy, pageProfileId: OcrProfileId) {
  const plan = planOcrArea({ ...region, mode: 'table', exportMark: undefined }, policy, pageProfileId);
  const maxCanvasPixels = Math.min(plan.raster.maxCanvasPixels, VERIFIED_TABLE_MAX_PIXELS);
  return {
    ...plan,
    raster: { ...plan.raster, maxCanvasPixels, preprocessing: ORIGINAL_PIXELS },
    cellPreprocessing: plan.raster.preprocessing.mode !== 'none' ? plan.raster.preprocessing : undefined,
  };
}
