import { warn } from '@/core/logger/service';

type WritePermissionHandle = FileSystemFileHandle & {
  requestPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState>;
};

type Result = 'ready' | 'declined' | 'dismissed' | 'unavailable';

/** Call directly from the Save gesture, before the signature scan or PDF composition. */
export async function requestPdfSaveWriteAccess(handle: FileSystemFileHandle | null): Promise<Result> {
  const target = handle as WritePermissionHandle | null;
  // No handle, or no explicit permission API: the picker/stream still enforces browser permissions.
  if (!target?.requestPermission) return 'ready';
  try {
    const access = await target.requestPermission({ mode: 'readwrite' });
    if (access === 'granted') return 'ready';
    return access === 'prompt' ? 'dismissed' : 'declined';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'dismissed';
    warn('session', 'PDF Save could not request write permission', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return 'unavailable';
  }
}

export function pdfSaveWriteAccessMessage(result: Exclude<Result, 'ready'>): string {
  const prefix = result === 'dismissed' ? 'Write permission was dismissed.'
    : result === 'declined' ? 'The browser did not grant write permission for the opened file.'
    : 'The browser could not request write permission for the opened file.';
  return `${prefix} Your edits are still open. Preparing a separate editable copy without overwriting the original.`;
}
