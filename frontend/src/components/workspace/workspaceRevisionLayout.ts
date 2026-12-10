import type { PageGraph, PageNode } from '@/core/pages/types';

/** Only a matching ordered physical layout can survive an in-place PDF revision swap. */
export function sameWorkspacePageLayout(previous: PageGraph<PageNode> | null | undefined, next: PageGraph<PageNode> | null | undefined): boolean {
  return Boolean(previous && next && previous.pages.length > 0 && previous.pages.length === next.pages.length
    && previous.pages.every((page, index) => {
      const other = next.pages[index];
      return page.pageId === other.pageId && page.width === other.width && page.height === other.height
        && page.rotation === other.rotation && workspacePageSize(page, 1) !== undefined;
    }));
}

/** PageGraph records unrotated PDF.js viewport dimensions (including UserUnit and CropBox). */
export function workspacePageSize(page: PageNode | null | undefined, scale: number): {width:number;height:number} | undefined {
  if (!page || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(page.width) || !Number.isFinite(page.height)
      || page.width <= 0 || page.height <= 0) return;
  const rotated = page.rotation === 90 || page.rotation === 270;
  return { width: (rotated ? page.height : page.width) * scale, height: (rotated ? page.width : page.height) * scale };
}

/** Page 1 is a cover; subsequent pages are paired 2–3, 4–5, etc. */
export function sameWorkspaceSpread(a: number, b: number): boolean {
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a > 0 && b > 0
    && Math.floor(a / 2) === Math.floor(b / 2);
}

/** Retain the shell across structural edits only within the same open file.
 * Layout validity does not imply equal geometry or permission to reuse pixels. */
export function canRetainWorkspaceHost(previous: PageGraph<PageNode> | null | undefined,
  next: PageGraph<PageNode> | null | undefined, previousGeneration: number | undefined, generation: number): boolean {
  if (!previous || !next || previousGeneration !== generation || previous.pages.length === 0 || next.pages.length === 0) return false;
  const ids = new Set<string>();
  return next.pages.every(page => {
    if (!page.pageId || ids.has(page.pageId) || !workspacePageSize(page, 1)) return false;
    ids.add(page.pageId);
    return true;
  });
}
