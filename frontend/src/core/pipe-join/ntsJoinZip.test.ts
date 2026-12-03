import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from '@/core/writer-v2/export/projectZip';
import type { NtsJoin } from './ntsJoin';

it('round-trips only a review join and the untouched original PDF in a standalone project', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const originalPdfBytes = await doc.save();
  const joins: NtsJoin[] = [{ pageNumber: 1,
    a: { annotationId: 'a', vertex: 1, x: 100, y: 100 },
    b: { annotationId: 'b', vertex: 0, x: 115, y: 100 } }];
  const input = { originalPdfBytes, elements: [], documentFingerprint: 'nts-fixture' };
  const saved = await exportPdfHubWriterProject({ ...input, ntsJoins: joins });
  const reopened = await importPdfHubWriterProject(saved.bytes);
  expect(reopened.originalPdfBytes).toEqual(originalPdfBytes);
  expect(reopened.manifest.ntsJoinProject?.basis).toBe('pdf-sheet-only');
  expect(reopened.manifest.ntsJoinProject?.joins).toEqual(joins);
  expect((await exportPdfHubWriterProject(input)).manifest.ntsJoinProject).toBeUndefined();
  await expect(exportPdfHubWriterProject({ ...input, originalPdfPlacement: 'host-pdf-prefix', ntsJoins: joins }))
    .rejects.toThrow('standalone');
  const archive = await JSZip.loadAsync(saved.bytes);
  const manifest = { ...saved.manifest, ntsJoinProject: { ...saved.manifest.ntsJoinProject, sourcePdfSha256: 'sha256:' + 'f'.repeat(64) } };
  archive.file('manifest.json', JSON.stringify(manifest));
  await expect(importPdfHubWriterProject(await archive.generateAsync({ type: 'uint8array' }))).rejects.toThrow('different PDF');
});
