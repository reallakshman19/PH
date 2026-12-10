/** Current Writer document identity is independent of native PDF identity
 * for standalone Writer documents. Never borrow a stale PDF or Writer key. */
export function resolveOwnedWriterDocumentKey(
  sessionKey: string | null | undefined,
  writerKey: string | null | undefined,
  isBlankWriter: boolean,
): string | null {
  if (!writerKey) return null;
  return (isBlankWriter ? !sessionKey : writerKey === sessionKey) ? writerKey : null;
}
