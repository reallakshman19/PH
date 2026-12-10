import type {OcrPageResult} from './types';
/** The rasterizer's verified mask and physical image footprints are both
 * required. Empty recognition on unverified whole-page imagery remains
 * incomplete. This proves where recognition ran, not that no text exists. */
export function hasVerifiedImageSupplement(page:OcrPageResult|undefined):boolean{
 return !!page&&page.pageType==='mixed'&&page.geometryProvenance==='pdf-user-space-v2'&&
  !!page.sourceImageRegions?.length&&page.sourceImageRegions.every(r=>
   [r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0)&&
  !!page.diagnostics?.some(d=>d.code==='OCR_MIXED_IMAGE_REGIONS')&&
  !page.diagnostics.some(d=>d.code==='OCR_MIXED_FULL_PAGE_FALLBACK');
}
