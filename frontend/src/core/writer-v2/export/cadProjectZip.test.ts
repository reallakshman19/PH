import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from './projectZip';

const source = Uint8Array.of(37, 80, 68, 70, 45, 9, 4);
const edit = { pageNumber: 1, pathId: 'cad-op-path-1-2', pathSha256: 'sha256:' + 'a'.repeat(64), x: 0, y: 0, hidden: true };

describe('standalone CAD project extension', () => {
  it('preserves original bytes, never writes a member for unchanged CAD, and round-trips deltas', async () => {
    const base = { originalPdfBytes: source, documentFingerprint: 'a', elements: [] };
    const plain = await exportPdfHubWriterProject(base);
    expect(plain.manifest.cadProject).toBeUndefined();
    const result = await exportPdfHubWriterProject({ ...base, cadPathEdits: [edit] });
    const out = await importPdfHubWriterProject(result.bytes);
    expect(out.originalPdfBytes).toEqual(source);
    expect(out.manifest.cadProject).toEqual({
      version: 1, edits: [edit], sourcePdfSha256: out.manifest.source?.originalPdfSha256,
    });
    const archive = await JSZip.loadAsync(result.bytes);
    const manifest = result.manifest;
    manifest.cadProject!.sourcePdfSha256 = 'sha256:' + '8'.repeat(64);
    archive.file('manifest.json', JSON.stringify(manifest));
    await expect(importPdfHubWriterProject(await archive.generateAsync({ type: 'uint8array' }))).rejects.toThrow('different source PDF');
  });
});
