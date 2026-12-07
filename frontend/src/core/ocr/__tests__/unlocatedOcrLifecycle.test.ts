import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { generateSearchablePdf } from '../export/searchablePdfGenerator';
import type { OcrDocumentResult } from '../types';
import { resolveEffectiveOcrCoverage } from '../ocrCoverage';
import { runOcrJob } from '../ocrJobRunner';
import { createOcrEngineRegistry } from '../engines/ocrEngineRegistry';
import { createTesseractJsEngine } from '../engines/tesseractJsEngine';
import { createOcrProjectPayload, readOcrProjectPayloadFromZip, writeOcrProjectPayloadToZip } from '../ocrProjectCodec';
import { exportOcrToJson, exportOcrToPlainText, projectOcrToMarkdownDocument } from '../export/ocrStructuredDocumentExporter';

it('recovers unlocated-only scan text after archive reopen without inventing boxes or claiming a complete scan', async () => {
  const source: OcrDocumentResult = {
    documentFingerprint: 'unlocated-only', engineId: 'tesseract-js', profileId: 'clean-scan',
    createdAt: '2026-12-07T00:00:00Z', diagnostics: [],
    pages: [{ pageIndex: 0, pageNumber: 1, width: 612, height: 792, status: 'partial',
      geometryProvenance: 'pdf-user-space-v2', words: [], lines: [], blocks: [],
      unlocatedText: ['CHECK VALVE', 'CHECK VALVE', 'SPOOL 2'] }],
  };
  const registry = createOcrEngineRegistry([createTesseractJsEngine({
    recognizer: { recognize: async () => ({ words: source.pages[0].unlocatedText!.map((text) => ({ text })) }) },
  })]);
  const { result: recognized } = await runOcrJob({
    id: 'unlocated-only', documentFingerprint: source.documentFingerprint, engineId: 'tesseract-js',
    registry, fallbackEngineIds: [], requestedProfileId: 'clean-scan', forceOcr: true,
    pages: [{ pageIndex: 0, width: 612, height: 792, imageBytes: new Uint8Array([1]),
      pixelToPdfTransform: [1, 0, 0, -1, 0, 792] }],
  });
  expect(recognized.pages[0]).toMatchObject({ status: 'partial', words: [], lines: [], blocks: [],
    unlocatedText: source.pages[0].unlocatedText });
  const zip = new JSZip();
  await writeOcrProjectPayloadToZip(zip, createOcrProjectPayload({ documentFingerprint: source.documentFingerprint, result: recognized }));
  const reopened = await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' })));
  expect(reopened?.result?.pages[0].unlocatedText).toEqual(source.pages[0].unlocatedText);
  const result = reopened!.result!;
  expect(resolveEffectiveOcrCoverage(result)).toMatchObject({ downloadMode: 'partial', allRequestedCompleted: false, incompletePageIndexes: [0] });
  expect(exportOcrToPlainText(result)).toContain('CHECK VALVE\nCHECK VALVE\nSPOOL 2');
  expect(JSON.parse(exportOcrToJson(result)).pages[0]).toMatchObject({ blocks: [], unlocatedText: source.pages[0].unlocatedText });
  const projected = projectOcrToMarkdownDocument(result);
  const fragment = projected.pages[0].blocks.find((block) => block.rawText.includes('SPOOL 2'));
  expect(fragment?.bbox).toBeUndefined();
  expect(fragment?.sourceWordIds).toEqual([]);
  expect(projected.markdown).toContain('CHECK VALVE\n\nCHECK VALVE\n\nSPOOL 2');
  expect(projected.zipCrops).toEqual([]);
  const original = await PDFDocument.create();
  original.addPage([612, 792]).drawText('NATIVE ORIGINAL');
  const pdfBytes = await original.save();
  for (const layerMode of ['word', 'line'] as const) {
    const output = await generateSearchablePdf({ pdfBytes, ocrResult: result, options: { layerMode } });
    expect(output.embeddedTextItemCount).toBe(0);
    expect((await PDFDocument.load(output.bytes)).getPageCount()).toBe(1);
  }
});
