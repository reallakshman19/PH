/** Runtime-only view intent, scoped to the open document session rather than
 * a virtualized page component or byte revision. No eager inventory reads. */
export function createPageFillRequests() {
  let generation = -1;
  const requests = new Map<string, { visible: boolean }>();
  function scope(next: number) {
    if (next !== generation) { requests.clear(); generation = next; }
  }
  return {
    read(next: number, pageId: string) { scope(next); return requests.get(pageId); },
    set(next: number, pageId: string, visible: boolean) {
      scope(next); requests.set(pageId, { visible });
    },
  };
}
export const pageFillRequests = createPageFillRequests();
