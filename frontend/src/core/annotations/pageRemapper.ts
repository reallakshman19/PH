import { v4 as uuidv4 } from 'uuid';
import type { PdfAnnotation, Point2D, Rect } from './types';
import {
  normalizeAnnotationGeometry,
} from './normalized';

/**
 * Pure page-remapping functions.
 * No store imports. No React imports. No side effects.
 * All return new arrays — zero mutation.
 *
 * These are called by the annotation store on DocumentEvent subscription.
 * They must be 100% unit-tested (easy — pure functions).
 */

/**
 * Remaps annotation pageNumbers after a page reorder operation.
 * @param annotations - current annotation array
 * @param order - order[newIndex] = oldIndex (0-based)
 *
 * Example: 3-page doc, order = [2, 0, 1]
 *   Page 0 moves to position 1 (order[1] = 0)
 *   Page 1 moves to position 2 (order[2] = 1)
 *   Page 2 moves to position 0 (order[0] = 2)
 */
export function remapAfterReorder(
  annotations: PdfAnnotation[],
  order: number[],          // 0-based new-to-old mapping
): PdfAnnotation[] {
  // Build old-to-new index: newPosition[oldIdx] = newIdx
  const oldToNew = new Array<number>(order.length);
  order.forEach((oldIdx, newIdx) => {
    oldToNew[oldIdx] = newIdx;
  });

  return annotations.map(a => {
    const zeroBasedPage = a.pageNumber - 1;
    // If the page exists in the order map, remap it
    if (zeroBasedPage >= 0 && zeroBasedPage < oldToNew.length) {
      const newZeroBasedPage = oldToNew[zeroBasedPage];
      if (newZeroBasedPage !== undefined) {
        return { ...a, pageNumber: newZeroBasedPage + 1 };
      }
    }
    return a;
  });
}

/**
 * Remaps annotation pageNumbers after pages are deleted.
 * Annotations on deleted pages are removed from the array.
 * Annotations on pages above the deleted pages shift down.
 *
 * @param deletedIndices - 0-based page indices that were deleted (unsorted OK)
 */
export function remapAfterDelete(
  annotations: PdfAnnotation[],
  deletedIndices: number[],
): PdfAnnotation[] {
  if (deletedIndices.length === 0) return annotations;

  const deletedSet = new Set(deletedIndices);
  const sortedDeleted = [...deletedIndices].sort((a, b) => a - b);

  return annotations
    .filter(a => !deletedSet.has(a.pageNumber - 1))   // remove annotations on deleted pages
    .map(a => {
      const zeroPage = a.pageNumber - 1;
      // Count how many deleted pages are below this annotation's page
      const shiftDown = sortedDeleted.filter(d => d < zeroPage).length;
      return shiftDown > 0 ? { ...a, pageNumber: a.pageNumber - shiftDown } : a;
    });
}

/**
 * Remaps annotation pageNumbers after pages are inserted.
 * Annotations at pages >= atIndex shift up by count.
 *
 * @param atIndex - 0-based index where pages were inserted (before this index)
 * @param count   - number of pages inserted
 */
export function remapAfterInsert(
  annotations: PdfAnnotation[],
  atIndex: number,
  count: number,
): PdfAnnotation[] {
  if (count <= 0) return annotations;

  return annotations.map(a => {
    // Pages at position >= atIndex shift up by count
    const zeroPage = a.pageNumber - 1;
    if (zeroPage >= atIndex) {
      return { ...a, pageNumber: a.pageNumber + count };
    }
    return a;
  });
}

/**
 * Remaps annotation rects after pages are rotated.
 * Transforms x/y/width/height (and any geometric sub-fields) to the new orientation.
 *
 * Coordinate convention: top-left origin, matching PDF.js viewport at scale=1.
 * page dimensions (width/height) come from PdfEditAdapter.getPageSize (PDF user units).
 *
 * @param rotations - per-page rotation info: pageIndex (0-based), angle (degrees CW delta),
 *                    width/height of the page BEFORE rotation
 */
export function remapAfterRotate(
  annotations: PdfAnnotation[],
  rotations: Array<{ pageIndex: number; angle: number; width: number; height: number }>,
): PdfAnnotation[] {
  if (rotations.length === 0) return annotations;

  const rotationMap = new Map(rotations.map((r) => [r.pageIndex, r]));

  return annotations.map((annotation) => {
    const rot = rotationMap.get(annotation.pageNumber - 1);
    if (!rot) return annotation;

    const normalizedAngle = ((rot.angle % 360) + 360) % 360;
    if (normalizedAngle === 0) return annotation;

    if (![90, 180, 270].includes(normalizedAngle)) throw new Error('Page rotation must be a multiple of 90 degrees.');
    const rotate = ({ x, y }: Point2D): Point2D => {
      if (normalizedAngle === 90) return { x: rot.height - y, y: x };
      if (normalizedAngle === 180) return { x: rot.width - x, y: rot.height - y };
      return { x: y, y: rot.width - x };
    };
    const oldRect = annotation.rect;
    const corners = [rotate({ x: oldRect.x, y: oldRect.y }), rotate({ x: oldRect.x + oldRect.width, y: oldRect.y + oldRect.height })];
    const rect: Rect = {
      x: Math.min(corners[0].x, corners[1].x),
      y: Math.min(corners[0].y, corners[1].y),
      width: Math.abs(corners[1].x - corners[0].x),
      height: Math.abs(corners[1].y - corners[0].y),
    };
    const transformPairs = (points: number[], relative = false): number[] => {
      const result: number[] = [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        const point = rotate({ x: points[i] + (relative ? oldRect.x : 0), y: points[i + 1] + (relative ? oldRect.y : 0) });
        result.push(point.x - (relative ? rect.x : 0), point.y - (relative ? rect.y : 0));
      }
      return result;
    };
    const data = { ...annotation.data };
    if (data.anchor) data.anchor = rotate(data.anchor);
    if (data.knee) data.knee = rotate(data.knee);
    if (data.leaders) data.leaders = data.leaders.map(leader=>({...leader,anchor:rotate(leader.anchor),...(leader.knee?{knee:rotate(leader.knee)}:{})}));
    if (data.points) data.points = transformPairs(data.points, data.coordinateSpace==='rect-local' || (data.coordinateSpace!=='page' && (annotation.type === 'line' || annotation.type === 'arrow')));
    if (data.paths) data.paths = data.paths.map((path) => transformPairs(path));
    if (data.textMarkupQuads && rect.width > 0 && rect.height > 0) {
      const absolute = data.textMarkupQuads.map((value, index) => index % 2 === 0
        ? oldRect.x + value * oldRect.width : oldRect.y + value * oldRect.height);
      data.textMarkupQuads = transformPairs(absolute).map((value, index) => index % 2 === 0
        ? (value - rect.x) / rect.width : (value - rect.y) / rect.height);
    }
    const outputPage =
      normalizedAngle === 90 || normalizedAngle === 270
        ? { width: rot.height, height: rot.width }
        : { width: rot.width, height: rot.height };
    const transformed = { ...annotation, rect, data };

    return {
      ...transformed,
      data: {
        ...data,
        geometryVersion: 2,
        normalizedGeometry: normalizeAnnotationGeometry(transformed, outputPage),
      },
    };
  });
}

/**
 * Remaps annotations after pages are duplicated.
 * Each duplicated page at sortedIndex[i] is inserted immediately after the original.
 * Annotations on duplicated pages are copied to the new pages; all other annotations
 * shift up to account for the inserted pages.
 *
 * @param pageIndices - 0-based indices of pages that were duplicated (unsorted OK)
 */
export interface DuplicateRemapOptions {
  createId?: () => string;
  now?: number;
}

export function remapAfterDuplicate(
  annotations: PdfAnnotation[],
  pageIndices: number[],
  options: DuplicateRemapOptions = {},
): PdfAnnotation[] {
  if (pageIndices.length === 0) return annotations;

  const sortedIndices = Array.from(new Set(pageIndices)).sort((a, b) => a - b);
  const createId = options.createId ?? uuidv4;
  const now = options.now ?? Date.now();

  // For each annotation, compute its new page number after duplicates are inserted
  // and collect copies for duplicated pages.
  const result: PdfAnnotation[] = [];

  for (const annotation of annotations) {
    const zeroPage = annotation.pageNumber - 1;
    // Count how many duplicated pages were inserted before this annotation's page
    const insertedBefore = sortedIndices.filter(idx => idx < zeroPage).length;
    result.push({ ...annotation, pageNumber: annotation.pageNumber + insertedBefore });
  }

  // Now add copies of annotations from duplicated pages to the new duplicate pages.
  // Duplicate of page at sortedIndices[i] lands at sortedIndices[i] + i + 1 (after offset).
  for (let i = 0; i < sortedIndices.length; i++) {
    const origIndex = sortedIndices[i];
    const insertedBefore = i; // i pages were already inserted before this one
    const newPageNumber = origIndex + insertedBefore + 2; // +1 for 1-based, +1 for "after original"

    for (const annotation of annotations) {
      if (annotation.pageNumber - 1 === origIndex) {
        result.push({
          ...annotation,
          id: createId(),
          pageNumber: newPageNumber,
          data: { ...annotation.data },
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  return result;
}
