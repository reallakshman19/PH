import { FileAdapter } from '@/adapters/file/FileAdapter';
import type { NativeDeletionAuthorization } from '@/core/annotations/nativeIntegrity';
import type { NativeAnnotationReadResult } from './nativeAnnotationReader';

// This is per-operation evidence, not a revision-wide cache or authorization.
// Keying on object identity keeps the parsed model out of serializable receipts.
const scans = new WeakMap<NativeDeletionAuthorization, {
  revision: string;
  result: NativeAnnotationReadResult;
}>();

/** Publish only a freshly parsed snapshot of the source used by the authorizer. */
export async function bindNativeSourceScan(
  authorization: NativeDeletionAuthorization,
  snapshot: Uint8Array,
  result: NativeAnnotationReadResult,
): Promise<void> {
  const revision = await FileAdapter.hashBytes(snapshot);
  if (revision !== authorization.sourceRevision) return;
  scans.set(authorization, { revision, result: structuredClone(result) });
}

export async function nativeSourceForWrite(
  bytes: Uint8Array,
  authorization: NativeDeletionAuthorization | undefined,
): Promise<{ bytes: Uint8Array; scan?: NativeAnnotationReadResult }> {
  const record = authorization && scans.get(authorization);
  if (!record || authorization.sourceRevision !== record.revision) return { bytes };
  // Hash and parse the same owned bytes so a change to the caller's view while
  // SHA-256 or PDF loading is pending cannot invalidate a successful match.
  const snapshot = new Uint8Array(bytes);
  if (await FileAdapter.hashBytes(snapshot) !== record.revision) return { bytes: snapshot };
  // Never let a later output mutate the source model reused by another writer.
  return { bytes: snapshot, scan: structuredClone(record.result) };
}
