import type { PdfAnnotation } from '@/core/annotations/types';
import type { SourceScene, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { previewNtsJoins, validNtsLimit, type JoinCandidate } from '@/core/pipe-join/ntsJoin';
import type { SourceRegion } from './sourceRegions';

export function guidedNtsIssue(region: SourceRegion): string | null {
  if (region.scale === 'scaled') return 'A scaled drawing needs confirmed region calibration. This preview never uses the title-block scale.';
  if (region.scale !== 'nts') return 'Mark this region Not to scale (NTS) before previewing sheet gaps.';
  if (region.view !== 'plan' && region.view !== 'elevation') return 'Guided NTS preview currently supports 2D plans and elevations. Isometric and schematic lines do not imply 3D routes.';
  if (region.lines !== 'centerline') return 'Confirm that the region lines represent centerlines. Paired outlines and other marks need a different review.';
  return null;
}

const LIMIT = 2_500;
const noDash = (dashes?: number[]) => !dashes?.some(value=>value>0);
function asStraightCenterline(path: SourceScenePath, pageNumber: number): PdfAnnotation | null {
  if (path.paintingOp !== 'stroke' || !noDash(path.dashArray)) return null;
  // PDF writers can emit consecutive move-to operations; move-only subpaths paint nothing.
  const painted=path.subpaths.filter(sub=>sub.isClosed || sub.operations.some(op=>op.type!=='move'));
  if (painted.length!==1) return null;
  const [subpath]=painted;
  if (subpath.isClosed || subpath.operations.length !== 2) return null;
  const [start,end]=subpath.operations;
  if (start.type!=='move' || end.type!=='line') return null;
  const {x:x1,y:y1}=start.point,{x:x2,y:y2}=end.point;
  if (![x1,y1,x2,y2].every(Number.isFinite) || Math.hypot(x2-x1,y2-y1)<1e-5) return null;
  // Temporary adapter to the existing review engine, not PDF markup or model storage.
  // No tag/bore is inferred, so none of these proposals are eligible for automatic apply.
  return {id:path.id,type:'perimeter-takeoff',pageNumber,createdAt:0,updatedAt:0,rect:path.bounds,
    data:{isPipeRun:true,coordinateSpace:'page',points:[x1,y1,x2,y2]}};
}

export function buildGuidedNtsPreview(region: SourceRegion, scene: SourceScene, limitMm: number): {
  scene: SourceScene; unsupported: number; candidates: JoinCandidate[]; comparisonLimited: boolean;
} {
  const issue=guidedNtsIssue(region);
  if (issue) throw new Error(issue);
  if (!validNtsLimit(limitMm)) throw new Error('Enter a sheet tolerance greater than 0 and no more than 6 mm.');
  if (scene.pageNumber !== region.pageNumber || scene.crossing === undefined
    || (['x','y','width','height'] as const).some(key=>Math.abs(scene.region[key]-region.rect[key])>1e-6)) {
    throw new Error('The bounded CAD preview does not match this source region.');
  }
  const lines: PdfAnnotation[]=[];
  const paths: SourceScenePath[]=[];
  for (const path of scene.paths) {
    const line=asStraightCenterline(path,scene.pageNumber);
    if (!line) continue;
    if (lines.length>=LIMIT) throw new Error('Too many straight strokes for one preview. Mark a smaller region.');
    lines.push(line);paths.push(path);
  }
  const joins=previewNtsJoins(lines,scene.pageNumber,limitMm,null,[]);
  return {scene:{...scene,paths,layers:[...new Set(paths.flatMap(p=>p.layerName?[p.layerName]:[]))].sort()},
    unsupported:scene.paths.length-paths.length,candidates:joins.candidates,comparisonLimited:joins.limited};
}
