import { pdfLib } from '@/core/pdf/lazyPdfLib';

export type PageDimensionPreset = 'A0' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'Letter' | 'Legal' | 'MatchFirstPage' | 'Custom';

export interface PageDimension {
  width: number;
  height: number;
}

export const PRESET_DIMENSIONS: Record<Exclude<PageDimensionPreset, 'MatchFirstPage' | 'Custom'>, PageDimension> = {
  A0: { width: 2383.94, height: 3370.39 },
  A1: { width: 1683.78, height: 2383.94 },
  A2: { width: 1190.55, height: 1683.78 },
  A4: { width: 595.28, height: 841.89 },
  A5: { width: 419.53, height: 595.28 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  A3: { width: 841.89, height: 1190.55 },
};

export type NormalizationStrategy = 'fit' | 'center' | 'expand';

export interface NormalizeOptions {
  preset: PageDimensionPreset;
  customDimensions?: PageDimension;
  strategy: NormalizationStrategy;
  pageIndices?: readonly number[];
  orientation?: 'preserve' | 'portrait' | 'landscape';
  signal?: AbortSignal;
}

export interface NormalizeResult {
  normalizedBytes: Uint8Array;
  modifiedPageCount: number;
  targetDimensions: PageDimension;
}

/** Compatibility byte-only entry point; the editor uses the same adapter inside its transaction. */
export async function normalizePdfPageDimensions(
  sourceBytes: Uint8Array,
  options: NormalizeOptions,
): Promise<NormalizeResult> {
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(sourceBytes, { updateMetadata: false });
  const { applyPdfResizeAtOriginalScale } = await import('./pdfNativePageResize');
  const changes = applyPdfResizeAtOriginalScale(doc, lib, options);
  const targetDimensions = options.preset === 'Custom' && options.customDimensions
    ? options.customDimensions
    : options.preset === 'MatchFirstPage'
      ? { width: doc.getPage(0).getWidth(), height: doc.getPage(0).getHeight() }
      : PRESET_DIMENSIONS[options.preset as keyof typeof PRESET_DIMENSIONS];
  return { normalizedBytes: changes.length ? await doc.save({ updateFieldAppearances: false }) : sourceBytes,
    modifiedPageCount: changes.length, targetDimensions };
}
