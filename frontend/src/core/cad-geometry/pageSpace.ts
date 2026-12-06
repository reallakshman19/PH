import type { Point2D } from './types';

/** Shared PDF default-user-space ↔ displayed crop-space convention.
 * Scale is applied after rotation; crop offsets are in PDF points.
 * Callers retain their own validation and document/page ownership rules.
 */
export interface PdfPageSpace {
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
  rotation: 0 | 90 | 180 | 270;
  scale?: number;
}

export function pdfPointToPageView(point: Point2D, space: PdfPageSpace): Point2D {
  const x=point.x-space.cropX, y=point.y-space.cropY, s=space.scale??1;
  switch(space.rotation) {
    case 0: return {x:x*s,y:(space.cropHeight-y)*s};
    case 90: return {x:y*s,y:x*s};
    case 180: return {x:(space.cropWidth-x)*s,y:y*s};
    case 270: return {x:(space.cropHeight-y)*s,y:(space.cropWidth-x)*s};
  }
}

export function pageViewPointToPdf(point: Point2D, space: PdfPageSpace): Point2D {
  const s=space.scale??1, x=point.x/s, y=point.y/s;
  switch(space.rotation) {
    case 0: return {x:space.cropX+x,y:space.cropY+(space.cropHeight-y)};
    case 90: return {x:space.cropX+y,y:space.cropY+x};
    case 180: return {x:space.cropX+(space.cropWidth-x),y:space.cropY+y};
    case 270: return {x:space.cropX+(space.cropWidth-y),y:space.cropY+(space.cropHeight-x)};
  }
}

export function pointBounds(points: readonly Point2D[]): {x:number;y:number;width:number;height:number} {
  let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity;
  for (const p of points) {x=Math.min(x,p.x);y=Math.min(y,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);}
  return {x,y,width:right-x,height:bottom-y};
}
