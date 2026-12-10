/** Visual continuity is source scoped; only exact-scale paint is fully resolved. */
export interface PageRasterOwner {
  doc: object | null;
  documentKey?: string | null;
  pageNumber: number;
}

export interface PageRasterIdentity extends PageRasterOwner {
  scale: number;
}

/** Ownership equivalence includes the closed-document state, unlike paint readiness. */
export function sameRasterOwner(previous: PageRasterOwner, next: PageRasterOwner): boolean {
  return previous.doc === next.doc && previous.documentKey === next.documentKey
    && previous.pageNumber === next.pageNumber;
}

export function sameRasterSource(previous: PageRasterIdentity | null | undefined, next: PageRasterIdentity): boolean {
  return Boolean(previous && next.doc && sameRasterOwner(previous, next));
}

export function isCurrentRaster(previous: PageRasterIdentity | null | undefined, next: PageRasterIdentity): boolean {
  return sameRasterSource(previous, next) && previous?.scale === next.scale;
}

/** Synchronous publication of an already completed detached render. Never
 * clear the visible raster for a cancelled or empty replacement. */
export function publishReplacementRaster(target: HTMLCanvasElement, replacement: HTMLCanvasElement, signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Replacement raster was cancelled.');
  if (target === replacement || replacement.width <= 0 || replacement.height <= 0)
    throw new Error('Replacement raster is invalid.');
  const context = target.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Cannot publish the completed PDF raster.');
  target.width = replacement.width;
  target.height = replacement.height;
  context.drawImage(replacement, 0, 0);
}
