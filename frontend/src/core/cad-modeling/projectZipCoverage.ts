export interface ProjectZipCoverage<T> {
  kind: 'opened' | 'handed-off';
  entries: readonly T[];
}

/** Count additions, modifications and removals relative to the exact captured project snapshot. */
export function countProjectZipChanges<T, K>(
  entries: readonly T[],
  coverage: ProjectZipCoverage<T> | null,
  key: (entry: T) => K,
  same: (a: T, b: T) => boolean,
): number {
  if (!coverage) return entries.length;
  if (entries === coverage.entries) return 0;
  const previous = new Map(coverage.entries.map(entry => [key(entry), entry]));
  let changed = 0;
  for (const entry of entries) {
    const id = key(entry), prior = previous.get(id);
    if (prior === undefined || !same(prior, entry)) changed++;
    previous.delete(id);
  }
  return changed + previous.size;
}
