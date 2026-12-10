interface HistoryPdfBasis {
  bytes: Uint8Array | null;
  documentKey?: string | null;
  revisionId: string | null;
}

/** History still resolves and verifies the stored bytes. Reusing the active
 * immutable byte array avoids a renderer reload for annotation-only history.
 * Revision identity alone is insufficient: verify actual byte equality. */
export function reuseIdenticalHistoryBytes(active: HistoryPdfBasis, target: HistoryPdfBasis & { bytes: Uint8Array }): Uint8Array {
  const previous = active.bytes;
  if (!previous || !active.documentKey || active.documentKey !== target.documentKey
    || active.revisionId !== target.revisionId || previous.length !== target.bytes.length)
    return target.bytes;
  if (previous === target.bytes) return previous;
  for (let i = 0; i < previous.length; i++) {
    if (previous[i] !== target.bytes[i]) return target.bytes;
  }
  return previous;
}
