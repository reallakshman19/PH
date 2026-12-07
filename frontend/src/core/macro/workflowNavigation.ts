import type { MacroPageLineageEntry } from './pageLineage';

/** User navigation after workflow capture is not a mutation conflict. Keep
 * selected original page occurrences, never silently switch to a duplicate
 * or imported page. If the visible page was deleted, choose the closest
 * surviving original page (or clamp if every original was replaced). */
export function reconcileWorkflowNavigation(
  lineage: readonly MacroPageLineageEntry[],
  selectedPages: readonly number[],
  currentPage: number,
): { selectedPages: number[]; currentPage: number } {
  const originalPositions = new Map<number, number>();
  lineage.forEach((entry, index) => {
    if (entry.sourceIndex !== null && entry.instanceId === 'source-' + entry.sourceIndex) {
      originalPositions.set(entry.sourceIndex + 1, index + 1);
    }
  });
  const selected = [...new Set(selectedPages.flatMap(page => {
    const next = originalPositions.get(page);
    return next === undefined ? [] : [next];
  }))].sort((a,b) => a-b);
  let nextCurrent = originalPositions.get(currentPage);
  if (nextCurrent === undefined) {
    let distance = Infinity;
    for (const [source, position] of originalPositions) {
      const delta = Math.abs(source-currentPage);
      if (delta < distance || (delta === distance && position < (nextCurrent ?? Infinity))) {
        nextCurrent = position;
        distance = delta;
      }
    }
  }
  return { selectedPages: selected, currentPage: nextCurrent ?? Math.max(1, Math.min(currentPage,lineage.length)) };
}
