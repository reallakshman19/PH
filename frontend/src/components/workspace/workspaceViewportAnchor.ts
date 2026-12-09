import type { PageNode } from '@/core/pages/types';
interface ViewportAnchor {
  generation:number; mode:string; page:PageNode|undefined; zoom:number;
  offset:number; horizontalOffset:number;
}
type NextViewport = Pick<ViewportAnchor,'generation'|'mode'|'page'|'zoom'>;
/** Keep a signed offset relative to the physical page, not its former index.
 * A page visible below the viewport top legitimately has a negative offset. */
export function retainedViewportOffsets(previous:ViewportAnchor|null|undefined,next:NextViewport) {
  const old=previous?.page, page=next.page;
  if (!previous || previous.generation!==next.generation || previous.mode!==next.mode
    || !old || !page || old.pageId!==page.pageId || old.width!==page.width || old.height!==page.height
    || old.rotation!==page.rotation || !Number.isFinite(previous.zoom) || previous.zoom<=0
    || !Number.isFinite(next.zoom) || next.zoom<=0) return {offset:0,horizontalOffset:0};
  const ratio=next.zoom/previous.zoom;
  const scaled=(value:number)=>Number.isFinite(value*ratio)?value*ratio:0;
  return {offset:scaled(previous.offset),horizontalOffset:scaled(previous.horizontalOffset)};
}
/** Clamp only the final physical scrollbar target, never the signed page anchor. */
export function clampViewportOffset(value:number,extent:number,viewport:number) {
  if (![value,extent,viewport].every(Number.isFinite))return 0;
  return Math.max(0,Math.min(value,Math.max(0,extent-viewport)));
}
