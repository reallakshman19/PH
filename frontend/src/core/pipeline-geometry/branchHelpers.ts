import type { AnnotationData, PdfAnnotation } from '@/core/annotations/types';
import type { ScaleCalibration } from '@/core/annotations/calibration';
import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import { isPipeEligibleAnnotation } from './pipelineCoordinateExport';
import { STANDARD_ASME_PIPE_SPECS } from './types';
import type { BranchDraftSpec } from './table-store/types';

export function getExistingBranchNames(annotations: PdfAnnotation[]): Set<string> {
  const names = new Set<string>();
  for (const ann of annotations) {
    if (isPipeEligibleAnnotation(ann, false)) {
      const bName = (ann.data?.branchName ?? ann.data?.text)?.toString().trim();
      if (bName) names.add(bName);
    }
  }
  return names;
}

/**
 * Generates an unused branch name (e.g. `/CUSTOM-4"-PIPE/B1` -> `/B2` -> `/B3`)
 * whenever `baseBranchName` is already assigned to another pipe run annotation.
 */
export function deriveNextBranchTag(
  baseBranchName: string,
  annotations: PdfAnnotation[],
): string {
  const normalizedBase = baseBranchName.trim() || '/PIPE/B1';
  const existing = getExistingBranchNames(annotations);
  if (!existing.has(normalizedBase)) {
    return normalizedBase;
  }

  const slashMatch = normalizedBase.match(/^(.*\/B)(\d+)$/i);
  if (slashMatch) {
    const [, prefix, numStr] = slashMatch;
    let nextNum = Math.max(2, parseInt(numStr, 10) + 1);
    while (existing.has(`${prefix}${nextNum}`)) {
      nextNum += 1;
    }
    return `${prefix}${nextNum}`;
  }

  const dashMatch = normalizedBase.match(/^(.*-B)(\d+)$/i);
  if (dashMatch) {
    const [, prefix, numStr] = dashMatch;
    let nextNum = Math.max(2, parseInt(numStr, 10) + 1);
    while (existing.has(`${prefix}${nextNum}`)) {
      nextNum += 1;
    }
    return `${prefix}${nextNum}`;
  }

  let suffixNum = 2;
  while (existing.has(`${normalizedBase}/B${suffixNum}`)) {
    suffixNum += 1;
  }
  return `${normalizedBase}/B${suffixNum}`;
}

export function deriveNextStartNodeNumber(annotations: PdfAnnotation[]): number {
  let maxStart = 0;
  for (const ann of annotations) {
    if (isPipeEligibleAnnotation(ann, false)) {
      const inc = typeof ann.data?.nodeIncrement === 'number' && ann.data.nodeIncrement > 0
        ? ann.data.nodeIncrement
        : 10;
      const start = typeof ann.data?.startNodeNumber === 'number' ? ann.data.startNodeNumber : 100;
      const pageVerts = getAnnotationPageVertices(ann);
      const ptCount = pageVerts.length >= 2 ? pageVerts.length : 2;
      const endNode = start + Math.max(0, ptCount - 1) * inc;
      if (endNode >= maxStart) {
        maxStart = endNode + inc;
      }
    }
  }
  return maxStart > 0 ? maxStart : 100;
}

export function buildBranchAnnotationData(
  draft: BranchDraftSpec,
  calibration?: ScaleCalibration,
): Partial<AnnotationData> {
  const npsMatch = Object.values(STANDARD_ASME_PIPE_SPECS).find(
    (s) => Math.abs(s.dnMm - draft.boreMm) < 0.5,
  );
  const outerDiameterMm = draft.outerDiameterMm ?? npsMatch?.outerDiameterMm;
  return {
    branchName: draft.branchName.trim() || '/PIPE/B1',
    elevationZ: draft.elevationZ,
    ...(typeof draft.startNodeNumber === 'number' ? { startNodeNumber: draft.startNodeNumber } : {}),
    routingMode: draft.routingMode,
    boreMm: draft.boreMm,
    ...(typeof outerDiameterMm === 'number' ? { outerDiameterMm } : {}),
    wallThickness: draft.wallThickness,
    pipingP1: draft.p1,
    t1: draft.t1,
    ...(typeof draft.t2 === 'number' ? { t2: draft.t2 } : {}),
    ...(typeof draft.t3 === 'number' ? { t3: draft.t3 } : {}),
    ...(typeof draft.fluidDensity === 'number' ? { fluidDensity: draft.fluidDensity } : {}),
    ...(draft.pipingClass ? { pipingClass: draft.pipingClass } : {}),
    ...(draft.materialName ? { materialName: draft.materialName } : {}),
    ...(calibration
      ? {
          dimensionScale: calibration.scaleRatio,
          dimensionUnit: calibration.unit,
          dimensionPrecision: calibration.precision,
        }
      : {}),
  };
}
