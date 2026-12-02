import { useAnnotationStore } from './store';
import {
  buildPageScaleUpdatePatches,
  resolveEffectiveCalibration,
  type ScaleCalibration,
} from './calibration';
import type { PdfAnnotation, Point2D } from './types';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { log } from '@/core/logger/service';
import { getPageViewportSize } from '@/core/pages/pageGraph';

export type ScaleApplyMode = 'rescale-geometry' | 'recalibrate-only';
export type ScaleAnchorMode = 'page-center' | 'selection-center' | 'origin';

export interface ApplyPageScaleOptions {
  rescaleGeometry?: boolean;
  anchorMode?: ScaleAnchorMode;
  defaultPageDimensions?: { width: number; height: number };
}

function getPageBoundsCenter(
  pageNumber: number,
  defaultDims?: { width: number; height: number },
): Point2D {
  const pages = useSessionStore.getState().pageGraph?.pages ?? [];
  const pageNode =
    pages[pageNumber - 1] ?? pages.find((page) => page.currentIndex === pageNumber - 1);

  if (pageNode) {
    const { width, height } = getPageViewportSize(pageNode);
    return { x: width / 2, y: height / 2 };
  }

  return {
    x: (defaultDims?.width ?? 595.28) / 2,
    y: (defaultDims?.height ?? 841.89) / 2,
  };
}

function getSelectionCenterForPage(
  annotations: PdfAnnotation[],
  pageNumber: number,
  fallbackCenter: Point2D,
): Point2D {
  const onPage = annotations.filter((ann) => ann.pageNumber === pageNumber);
  if (onPage.length === 0) return fallbackCenter;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const ann of onPage) {
    minX = Math.min(minX, ann.rect.x);
    minY = Math.min(minY, ann.rect.y);
    maxX = Math.max(maxX, ann.rect.x + ann.rect.width);
    maxY = Math.max(maxY, ann.rect.y + ann.rect.height);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return fallbackCenter;
  }

  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
  };
}

/**
 * Infers whether scale changes should default to rescaling drawn geometry.
 * Blank CAD canvases / active CAD-grid sheets without imported PDF vectors default to true
 * so drawn pipe geometry resizes on paper while keeping real-world measurements intact.
 */
export function detectDefaultRescaleGeometry(targetPage: number): boolean {
  const annState = useAnnotationStore.getState();
  const pageAnns = annState.annotations.filter((ann) => ann.pageNumber === targetPage);
  if (pageAnns.length === 0) return false;

  const hasNativeImportedVectors = pageAnns.some(
    (ann) =>
      ann.data?.nativeLineIntent === 'geometry' ||
      ann.data?.nativeLineIntent === 'native-measurement',
  );
  if (hasNativeImportedVectors) return false;

  const sessionState = useSessionStore.getState();
  const hasCadGrid = useEditorStore.getState().cadGridMode !== 'none';

  return Boolean(sessionState.isBlankCanvas || hasCadGrid);
}

/** Changes calibration and drawn geometry in a single document history action. */
export async function applyPageScaleCalibration(
  targetPage: number,
  nextCal: ScaleCalibration,
  scope: 'page' | 'all',
  options?: ApplyPageScaleOptions,
): Promise<boolean> {
  if (!Number.isFinite(nextCal.scaleRatio) || nextCal.scaleRatio <= 0 || !Number.isFinite(nextCal.precision)) {
    return false;
  }
  const effectiveTarget: number | 'all' = scope === 'all' ? 'all' : targetPage;
  const rescaleGeometry = options?.rescaleGeometry ?? false;
  const anchorMode = options?.anchorMode ?? 'page-center';
  const applied = await useAnnotationStore.getState().applyScaleCalibration(
    effectiveTarget,
    nextCal,
    ({ annotations, pageCalibrations }) => buildPageScaleUpdatePatches(
      annotations,
      effectiveTarget,
      (page, annotation) => resolveEffectiveCalibration(pageCalibrations[page], annotation?.data).scaleRatio,
      nextCal,
      (page) => {
        if (anchorMode === 'origin') return { x: 0, y: 0 };
        const pageCenter = getPageBoundsCenter(page, options?.defaultPageDimensions);
        return anchorMode === 'selection-center'
          ? getSelectionCenterForPage(annotations, page, pageCenter)
          : pageCenter;
      },
      rescaleGeometry,
    ),
  );
  if (!applied) return false;

  log('annotation', 'Drawing scale calibration applied', {
    scope,
    targetPage,
    scaleRatio: nextCal.scaleRatio,
    unit: nextCal.unit,
    precision: nextCal.precision,
    rescaleGeometry,
  });

  return true;
}
