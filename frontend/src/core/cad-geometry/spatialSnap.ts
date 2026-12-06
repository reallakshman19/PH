import {NearbyPointIndex,finitePoint} from './pointIndex';
import type { CadLineSegment, Point2D } from './types';

function euclideanDistance(p1: Point2D, p2: Point2D): number {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

export interface SnapResult {
  lines: CadLineSegment[];
  snappedVertexCount: number;
  droppedDegenerateCount: number;
}

/**
 * Snaps line endpoints that are within `epsilon` distance of each other into shared canonical vertices.
 * Drops degenerate zero-length segments resulting from snapping.
 *
 * @param lines Array of line segments to snap.
 * @param epsilon Tolerance radius in points (default: 0.5).
 */
export function snapLineEndpoints(
  lines: CadLineSegment[],
  epsilon = 0.5,
): SnapResult {
  if (lines.length === 0 || !Number.isFinite(epsilon) || epsilon <= 0) {
    return { lines: [...lines], snappedVertexCount: 0, droppedDegenerateCount: 0 };
  }

  const index=new NearbyPointIndex<Point2D>(epsilon);
  const findCanonical=(pt:Point2D)=>index.near(pt).sort((a,b)=>euclideanDistance(pt,a)-euclideanDistance(pt,b))[0]??null;
  const resolvePoint = (pt: Point2D): { point: Point2D; wasSnapped: boolean } => {
    const match = findCanonical(pt);
    if (match) {
      return { point: match, wasSnapped: match !== pt && (match.x !== pt.x || match.y !== pt.y) };
    }
    // Create new canonical vertex
    const newCanon: Point2D = { x: pt.x, y: pt.y };
    index.insert(newCanon,newCanon);
    return { point: newCanon, wasSnapped: false };
  };

  let snappedVertexCount = 0;
  let droppedDegenerateCount = 0;
  const processedLines: CadLineSegment[] = [];

  for (const line of lines) {
    if(!finitePoint(line.start)||!finitePoint(line.end)){processedLines.push(line);continue;}
    const resStart = resolvePoint(line.start);
    const resEnd = resolvePoint(line.end);

    if (resStart.wasSnapped) snappedVertexCount++;
    if (resEnd.wasSnapped) snappedVertexCount++;

    const len = euclideanDistance(resStart.point, resEnd.point);
    // Drop segments that collapsed to zero length
    if (len < 1e-5) {
      droppedDegenerateCount++;
      continue;
    }

    processedLines.push({
      ...line,
      start: resStart.point,
      end: resEnd.point,
      length: len,
    });
  }

  return {
    lines: processedLines,
    snappedVertexCount,
    droppedDegenerateCount,
  };
}
