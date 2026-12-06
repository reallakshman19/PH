import { log, error, warn } from '@/core/logger/service';
import { downloadBlob } from '@/core/document/download';
import { PdfDiskWriteError, type PdfDiskWriteStage } from './PdfDiskWriteError';

export interface PickedPdfFile {
  name: string;
  bytes: Uint8Array;
  handle?: FileSystemFileHandle;
}

export interface PickedPdfFileSource {
  file: File;
  handle?: FileSystemFileHandle;
}

interface PermissionCapableFileHandle extends FileSystemFileHandle {
  queryPermission: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

declare global {
  interface Window {
    showOpenFilePicker?: (options?: unknown) => Promise<FileSystemFileHandle[]>;
    showSaveFilePicker?: (options?: unknown) => Promise<FileSystemFileHandle>;
  }
}

export type PdfCopyDelivery = 'saved' | 'download-started' | 'cancelled';

interface ExistingPdfWriteGuard {
  expectedFingerprint: string | null;
  assertSnapshotCurrent: () => void;
}

export class FileAdapter {
  static readonly MAX_PDF_SIZE_MB = 100;
  static readonly MAX_PDF_SIZE_BYTES = this.MAX_PDF_SIZE_MB * 1024 * 1024;

  static async hashBytes(bytes: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', this.toArrayBuffer(bytes));
    const hash = Array.from(new Uint8Array(digest))
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    return `sha256:${hash}`;
  }

  static async pickPdfFileSources(multiple: boolean): Promise<PickedPdfFileSource[]> {
    try {
      if (window.isSecureContext && window.showOpenFilePicker) {
        const handles = await window.showOpenFilePicker({
          multiple,
          types: [
            {
              description: 'PDF Documents',
              accept: { 'application/pdf': ['.pdf'] },
            },
          ],
          excludeAcceptAllOption: false,
        });

        const files = await Promise.all(
          handles.map((handle) => this.readPickedHandleSource(handle)),
        );

        log('session', 'Files selected via File System Access API', { count: files.length });
        return files;
      }

      return await this.pickViaInputSources(multiple);
    } catch (err) {
      if (this.isHandleAccessError(err)) {
        warn('session', 'File handle read failed, falling back to input picker', {
          error: String(err),
        });
        return await this.pickViaInputSources(multiple);
      }
      error('system', 'File selection failed', { error: String(err) });
      throw err;
    }
  }

  static async pickPdfFiles(multiple: boolean): Promise<PickedPdfFile[]> {
    const sources = await this.pickPdfFileSources(multiple);
    return await Promise.all(sources.map((source) => this.readPdfSource(source)));
  }

  static async savePdfBytes(
    bytes: Uint8Array,
    suggestedName: string,
    existingHandle: FileSystemFileHandle | null,
    guard?: ExistingPdfWriteGuard,
  ): Promise<FileSystemFileHandle | null> {
    try {
      if (existingHandle) {
        if (guard) await this.writeExistingPdf(existingHandle, bytes, guard);
        else await this.writePdfForSave(existingHandle, bytes);
        log('session', 'PDF saved to existing handle', { fileName: suggestedName, size: bytes.byteLength });
        return existingHandle;
      }

      if (window.isSecureContext && window.showSaveFilePicker) {
        let handle: FileSystemFileHandle;
        try {
          handle = await this.pickSaveTarget(suggestedName, 'pdf');
        } catch (err) {
          // Export composition can outlive the browser's transient user
          // activation. A late save picker then rejects with SecurityError.
          // Download the completed PDF rather than discard it.
          if (err instanceof DOMException && err.name === 'SecurityError') {
            warn('session', 'Save picker was blocked; falling back to PDF download', {
              fileName: suggestedName,
              error: String(err),
            });
            this.downloadBytes(bytes, suggestedName);
            return null;
          }
          // Aborted/cancelled pickers and unrelated failures are not success.
          throw err;
        }

        await this.writePdfForSave(handle, bytes);
        log('session', 'PDF saved via File System Access API', { fileName: suggestedName, size: bytes.byteLength });
        return handle;
      }

      this.downloadBytes(bytes, suggestedName);
      return null;
    } catch (err) {
      error('system', 'Save failed', { fileName: suggestedName, error: String(err) });
      throw err;
    }
  }

  /**
   * For non-mutating outputs only. A browser download does not confirm the
   * file was written; callers must not use it to authorize a source mutation.
   */
  static async deliverPdfCopy(bytes: Uint8Array, name: string): Promise<PdfCopyDelivery> {
    if (!window.isSecureContext || !window.showSaveFilePicker) {
      this.downloadBytes(bytes, name);
      return 'download-started';
    }
    let handle: FileSystemFileHandle;
    try {
      handle = await this.pickSaveTarget(name, 'pdf');
    } catch (err) {
      if (err instanceof DOMException) {
        if (err.name === 'AbortError') return 'cancelled';
        if (err.name === 'SecurityError' || err.name === 'NotAllowedError') {
          this.downloadBytes(bytes, name);
          return 'download-started';
        }
      }
      throw err;
    }
    try {
      await this.writePdfForSave(handle, bytes);
      return 'saved';
    } catch (cause) {
      warn('session', 'Copy destination write failed; falling back to download', { fileName: name, error: String(cause) });
      this.downloadBytes(bytes, name);
      return 'download-started';
    }
  }

  static downloadBytes(bytes: Uint8Array, name: string, mimeType = 'application/pdf'): void {
    const blob = new Blob([this.toArrayBuffer(bytes)], { type: mimeType });
    downloadBlob(blob, name);
    log('session', 'File download started', { fileName: name, mimeType, size: bytes.byteLength });
  }

  static async pickSaveTarget(suggestedName: string, kind: 'pdf' | 'writer-project' | 'zip'): Promise<FileSystemFileHandle> {
    if (!window.isSecureContext || !window.showSaveFilePicker) {
      throw new Error('The browser cannot confirm a file save.');
    }
    const type = kind === 'pdf'
      ? { description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] } }
      : { description: kind === 'zip' ? 'ZIP archive' : 'DocPlane Writer project', accept: { 'application/zip': ['.zip'] } };
    return window.showSaveFilePicker({ suggestedName, types: [type], excludeAcceptAllOption: false });
  }

  private static async assertExistingPdfUnchanged(
    handle: FileSystemFileHandle,
    expectedFingerprint: string | null,
  ): Promise<void> {
    let actual: string;
    try {
      if (!expectedFingerprint) throw new Error('File fingerprint unavailable');
      const file = await handle.getFile();
      if (file.size > this.MAX_PDF_SIZE_BYTES) throw new Error('File exceeds the verification size limit');
      actual = await this.hashBytes(new Uint8Array(await file.arrayBuffer()));
    } catch (cause) {
      throw new Error('Cannot safely save: the file on disk could not be verified. Use Download editable copy to keep your edits in a separate PDF.', { cause });
    }
    if (actual !== expectedFingerprint) {
      throw new Error('Cannot safely save: the file on disk changed since it was opened or last saved. Use Download editable copy to keep your edits in a separate PDF.');
    }
  }

  private static async writeExistingPdf(
    handle: FileSystemFileHandle,
    bytes: Uint8Array,
    guard: ExistingPdfWriteGuard,
  ): Promise<void> {
    await this.assertExistingPdfUnchanged(handle, guard.expectedFingerprint);
    guard.assertSnapshotCurrent();
    await this.writePdfForSave(handle, bytes, {
      beforeWrite: guard.assertSnapshotCurrent,
      // Writes are staged until close. Check again just before committing,
      // although the browser cannot lock a file against all external programs.
      beforeClose: () => this.assertExistingPdfUnchanged(handle, guard.expectedFingerprint),
    });
  }

  private static async writePdfForSave(
    handle: FileSystemFileHandle,
    bytes: Uint8Array,
    guards?: { beforeWrite: () => void; beforeClose: () => Promise<void> },
  ): Promise<void> {
    const io = async <T>(stage: PdfDiskWriteStage, run: () => Promise<T>): Promise<T> => {
      try { return await run(); } catch (cause) { throw new PdfDiskWriteError(stage, cause); }
    };
    const writable = await io('open', () => handle.createWritable());
    try {
      guards?.beforeWrite();
      await io('write', () => writable.write(this.toArrayBuffer(bytes)));
      await guards?.beforeClose();
      await io('close', () => writable.close());
    } catch (error) {
      try { await writable.abort(); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  }

  static async writeHandle(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
    const writable = await handle.createWritable();
    await writable.write(this.toArrayBuffer(bytes));
    await writable.close();
  }

  private static toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    if (
      bytes.byteOffset === 0
      && bytes.byteLength === bytes.buffer.byteLength
      && bytes.buffer instanceof ArrayBuffer
    ) {
      return bytes.buffer;
    }

    const sliced = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    );
    if (sliced instanceof ArrayBuffer) {
      return sliced;
    }
    return Uint8Array.from(bytes).buffer;
  }

  private static async pickViaInputSources(
    multiple: boolean,
  ): Promise<PickedPdfFileSource[]> {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/pdf,.pdf';
      input.multiple = multiple;

      input.onchange = () => {
        const selectedFiles = Array.from(input.files ?? []);
        log('session', 'Files selected via input fallback', { count: selectedFiles.length });
        resolve(selectedFiles.map((file) => ({ file })));
      };

      // Closing the picker without selecting a file must release the pending
      // request as well as a successful selection.
      input.oncancel = () => resolve([]);
      input.onerror = () => reject(new Error('Unable to open file input'));
      input.click();
    });
  }

  private static assertPdfFile(file: File): void {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      throw new Error(`Invalid file type: ${file.type || 'unknown'}`);
    }
    if (file.size > this.MAX_PDF_SIZE_BYTES) {
      throw new Error(
        `File too large: ${(file.size / 1024 / 1024).toFixed(2)}MB. Max allowed is ${this.MAX_PDF_SIZE_MB}MB.`,
      );
    }
  }

  private static async readPdfSource(source: PickedPdfFileSource): Promise<PickedPdfFile> {
    this.assertPdfFile(source.file);
    return {
      name: source.file.name,
      bytes: new Uint8Array(await source.file.arrayBuffer()),
      ...(source.handle ? { handle: source.handle } : {}),
    };
  }

  private static async readPickedHandleSource(
    handle: FileSystemFileHandle,
  ): Promise<PickedPdfFileSource> {
    try {
      return await this.readPickedHandleSourceOnce(handle);
    } catch (err) {
      if (!this.isHandleAccessError(err)) {
        throw err;
      }

      const permission = await this.requestReadPermission(handle);
      if (permission !== 'granted') {
        throw err;
      }

      return await this.readPickedHandleSourceOnce(handle);
    }
  }

  private static async readPickedHandleSourceOnce(
    handle: FileSystemFileHandle,
  ): Promise<PickedPdfFileSource> {
    return {
      file: await handle.getFile(),
      handle,
    };
  }

  private static isHandleAccessError(err: unknown): boolean {
    if (!(err instanceof DOMException)) {
      return false;
    }
    return err.name === 'NotReadableError' || err.name === 'NotAllowedError' || err.name === 'NotFoundError';
  }

  private static async requestReadPermission(
    handle: FileSystemFileHandle,
  ): Promise<PermissionState> {
    const permissionHandle = handle as PermissionCapableFileHandle;
    if (
      typeof permissionHandle.queryPermission !== 'function' ||
      typeof permissionHandle.requestPermission !== 'function'
    ) {
      return 'prompt';
    }

    const query = await permissionHandle.queryPermission({ mode: 'read' });
    if (query === 'granted') {
      return query;
    }

    return await permissionHandle.requestPermission({ mode: 'read' });
  }
}
