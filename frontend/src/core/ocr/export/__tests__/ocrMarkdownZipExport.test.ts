import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { PageGraph, PageNode } from '@/core/pages/types';
import { createOcrRegion } from '@/core/ocr/ocrRegionModel';
import type { OcrDocumentResult } from '@/core/ocr/types';
import { projectOcrToMarkdownDocument } from '../ocrMarkdownProjection';
import {
  computeMarkdownZipCropScale,
  exportOcrMarkdownZip,
  isPngByteHeader,
  OcrMarkdownZipExportError,
} from '../ocrMarkdownZipExport';

const VALID_PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
const DUMMY_PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

function createPhysicsDocument(): OcrDocumentResult {
  return {
    documentFingerprint: 'doc-phase5-physics',
    createdAt: '2026-11-28T00:00:00.000Z',
    engineId: 'tesseract-js',
    profileId: 'balanced',
    diagnostics: [],
    pages: [
      {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        pageId: 'pg-id-1',
        geometryProvenance: 'pdf-user-space-v2',
        width: 595,
        height: 842,
        viewportTransform: [1, 0, 0, -1, 0, 842],
        blocks: [
          {
            id: 'blk-intro-mixed',
            type: 'paragraph',
            text: "Every particle attracts every other particle.\nF = G m1 m2 / r2\nHere G is the universal constant.\n6.67 x 10-11 Nm2/kg2\nThus the force acts along the joining line.",
            rect: { x: 60, y: 500, width: 420, height: 180 },
            lineIds: ['l1', 'l2', 'l3', 'l4', 'l5'],
            wordIds: [],
          },
        ],
        lines: [
          {
            id: 'l1',
            pageIndex: 0,
            text: 'Every particle attracts every other particle.',
            confidence: 0.96,
            bbox: { x: 60, y: 650, width: 400, height: 20 },
            wordIds: [],
          },
          {
            id: 'l2',
            pageIndex: 0,
            text: 'F = G m1 m2 / r2',
            confidence: 0.72,
            bbox: { x: 140, y: 610, width: 180, height: 24 },
            wordIds: [],
          },
          {
            id: 'l3',
            pageIndex: 0,
            text: 'Here G is the universal constant.',
            confidence: 0.95,
            bbox: { x: 60, y: 575, width: 320, height: 20 },
            wordIds: [],
          },
          {
            id: 'l4',
            pageIndex: 0,
            text: '6.67 x 10-11 Nm2/kg2',
            confidence: 0.65,
            bbox: { x: 140, y: 535, width: 190, height: 22 },
            wordIds: [],
          },
          {
            id: 'l5',
            pageIndex: 0,
            text: 'Thus the force acts along the joining line.',
            confidence: 0.97,
            bbox: { x: 60, y: 500, width: 400, height: 20 },
            wordIds: [],
          },
        ],
        words: [],
      },
      {
        status: 'complete',
        pageIndex: 21,
        pageNumber: 22,
        pageId: 'pg-id-22',
        geometryProvenance: 'pdf-user-space-v2',
        width: 595,
        height: 842,
        viewportTransform: [1, 0, 0, -1, 0, 842],
        blocks: [
          {
            id: 'blk-kepler-row',
            type: 'paragraph',
            text: 'Orbit sketch Planet moves in ellipse T^2 proportional to r^3',
            rect: { x: 50, y: 400, width: 480, height: 120 },
            lineIds: ['l-kepler'],
            wordIds: ['w-diag-1', 'w-diag-2', 'w-law-1', 'w-law-2', 'w-law-3', 'w-law-4'],
          },
        ],
        lines: [
          {
            id: 'l-kepler',
            pageIndex: 21,
            text: 'Orbit sketch Planet moves in ellipse T^2 proportional to r^3',
            confidence: 0.9,
            bbox: { x: 50, y: 400, width: 480, height: 120 },
            wordIds: ['w-diag-1', 'w-diag-2', 'w-law-1', 'w-law-2', 'w-law-3', 'w-law-4'],
          },
        ],
        words: [
          { id: 'w-diag-1', pageIndex: 21, text: 'Orbit', normalizedText: 'orbit', confidence: 0.85, bbox: { x: 70, y: 450, width: 55, height: 18 } },
          { id: 'w-diag-2', pageIndex: 21, text: 'sketch', normalizedText: 'sketch', confidence: 0.82, bbox: { x: 130, y: 450, width: 60, height: 18 } },
          { id: 'w-law-1', pageIndex: 21, text: 'T^2', normalizedText: 't^2', confidence: 0.94, bbox: { x: 310, y: 450, width: 32, height: 18 } },
          { id: 'w-law-2', pageIndex: 21, text: 'proportional', normalizedText: 'proportional', confidence: 0.95, bbox: { x: 348, y: 450, width: 95, height: 18 } },
          { id: 'w-law-3', pageIndex: 21, text: 'to', normalizedText: 'to', confidence: 0.96, bbox: { x: 448, y: 450, width: 20, height: 18 } },
          { id: 'w-law-4', pageIndex: 21, text: 'r^3', normalizedText: 'r^3', confidence: 0.95, bbox: { x: 474, y: 450, width: 28, height: 18 } },
        ],
      },
    ],
  };
}

describe('ocrMarkdownZipExport & Phase 5 marked regions', () => {
  it('substitutes only inside marked rectangles while keeping adjacent vertical and horizontal prose intact', () => {
    const doc = createPhysicsDocument();
    const unconfirmedEq1 = createOcrRegion({
      id: 'reg-f',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      reviewedLatex: 'F=Gm_1m_2/r^2',
      latexConfirmed: false, // Must NOT emit LaTeX before Save and confirm
      bbox: { x: 130, y: 606, width: 200, height: 32 },
    });
    const confirmedEq2 = createOcrRegion({
      id: 'reg-g',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      reviewedLatex: 'G=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}',
      latexConfirmed: true,
      latexConfirmedAt: '2026-11-28T01:00:00.000Z',
      bbox: { x: 130, y: 530, width: 210, height: 32 },
    });
    const figurePage22 = createOcrRegion({
      id: 'reg-kepler-fig',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-22',
      pageIndex: 21,
      mode: 'review',
      exportMark: 'figure',
      bbox: { x: 60, y: 400, width: 170, height: 120 },
    });

    const standalone = projectOcrToMarkdownDocument(doc, {
      assetMode: 'standalone',
      regions: [unconfirmedEq1, confirmedEq2, figurePage22],
    });

    // Standalone keeps no broken assets/... links
    expect(standalone.markdown).not.toContain('assets/');
    // Adjacent prose survives cleanly around replaced bands
    expect(standalone.markdown).toContain('Every particle attracts every other particle.');
    expect(standalone.markdown).toContain('Here G is the universal constant.');
    expect(standalone.markdown).toContain('Thus the force acts along the joining line.');
    // Unconfirmed equation stays intelligible marker, never emits raw LaTeX delimiters
    expect(standalone.markdown).toContain('[Unresolved Equation (Page 1, region: reg-f)');
    expect(standalone.markdown).not.toContain('F=Gm_1m_2/r^2');
    // Confirmed equation emits exact LaTeX block with sign, exponent, and units
    expect(standalone.markdown).toContain('$$\nG=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}\n$$');
    // Unresolved Figure contains kind & source page
    expect(standalone.markdown).toContain('[Unresolved Figure (Page 22, region: reg-kepler-fig)');
    // Diagram words replaced inside figure box while right-side Kepler laws column survives
    expect(standalone.markdown).not.toContain('Orbit sketch');
    expect(standalone.markdown).toContain('T^2 proportional to r^3');

    const zipProj = projectOcrToMarkdownDocument(doc, {
      assetMode: 'zip',
      regions: [unconfirmedEq1, confirmedEq2, figurePage22],
    });
    expect(zipProj.markdown).toContain('assets/page-1-1.png');
    expect(zipProj.markdown).toContain('assets/page-22-1.png');
    expect(zipProj.zipCrops).toHaveLength(2);
    expect(zipProj.stats.verifiedEquations).toBe(1);
    expect(zipProj.stats.unresolvedMarkedRegions).toBe(2);
  });

  it('handles rotated CropBox projection geometry via PageGraph pageId remapping', () => {
    const doc: OcrDocumentResult = {
      documentFingerprint: 'doc-rotated',
      createdAt: '2026-11-28T00:00:00.000Z',
      engineId: 'tesseract-js',
      profileId: 'balanced',
      diagnostics: [],
      pages: [
        {
          status: 'complete',
          pageIndex: 1,
          pageNumber: 2,
          pageId: 'pg-rot-1',
          geometryProvenance: 'pdf-user-space-v2',
          orientationDeg: 90,
          width: 792,
          height: 612,
          // 90 deg rotation + CropBox offset [20, 40]: displayX ~ pdfY - 40, displayY ~ pdfX - 20
          viewportTransform: [0, 1, 1, 0, -40, -20],
          blocks: [
            {
              id: 'b-rot',
              type: 'paragraph',
              text: 'Before rot\nE = mc^2\nAfter rot',
              rect: { x: 40, y: 100, width: 300, height: 180 },
              lineIds: ['lr1', 'lr2', 'lr3'],
              wordIds: [],
            },
          ],
          lines: [
            { id: 'lr1', pageIndex: 1, text: 'Before rot', confidence: 0.95, bbox: { x: 60, y: 120, width: 20, height: 100 }, wordIds: [] },
            { id: 'lr2', pageIndex: 1, text: 'E = mc^2', confidence: 0.7, bbox: { x: 140, y: 120, width: 24, height: 120 }, wordIds: [] },
            { id: 'lr3', pageIndex: 1, text: 'After rot', confidence: 0.95, bbox: { x: 220, y: 120, width: 20, height: 100 }, wordIds: [] },
          ],
          words: [],
        },
      ],
    };

    const staleIndexRegion = createOcrRegion({
      id: 'reg-rot-eq',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: 'doc-rotated',
      pageId: 'pg-rot-1',
      pageIndex: 0, // stale index before page reorder; pageId must resolve to physical index 1
      mode: 'review',
      exportMark: 'equation',
      reviewedLatex: 'E = mc^2',
      latexConfirmed: true,
      latexConfirmedAt: '2026-11-28T00:00:00.000Z',
      bbox: { x: 135, y: 115, width: 32, height: 130 },
    });

    const pageGraph: PageGraph<PageNode> = {
      pages: [
        { pageId: 'pg-other', documentKey: 'doc-rotated', originalPageNumber: 1, currentIndex: 0, width: 595, height: 842, rotation: 0 },
        { pageId: 'pg-rot-1', documentKey: 'doc-rotated', originalPageNumber: 2, currentIndex: 1, width: 792, height: 612, rotation: 90 },
      ],
    };

    const proj = projectOcrToMarkdownDocument(doc, {
      assetMode: 'zip',
      regions: [staleIndexRegion],
      pageGraph,
    });

    expect(proj.pages).toHaveLength(1);
    expect(proj.pages[0]?.pageNumber).toBe(2);
    expect(proj.markdown).toContain('Before rot');
    expect(proj.markdown).toContain('$$\nE = mc^2\n$$');
    expect(proj.markdown).toContain('After rot');
    expect(proj.markdown).not.toContain('assets/');
  });

  it('builds a valid ZIP sequentially with peakLiveCropCount === 1 and resolves every asset link', async () => {
    const doc = createPhysicsDocument();
    const unconfirmedEq = createOcrRegion({
      id: 'reg-eq-unconfirmed',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      bbox: { x: 130, y: 606, width: 200, height: 32 },
    });
    const figureReg = createOcrRegion({
      id: 'reg-fig-kepler',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-22',
      pageIndex: 21,
      mode: 'review',
      exportMark: 'figure',
      bbox: { x: 60, y: 400, width: 170, height: 120 },
    });

    let activeRasters = 0;
    let observedMaxConcurrent = 0;

    const exported = await exportOcrMarkdownZip({
      ocrResult: doc,
      regions: [unconfirmedEq, figureReg],
      pdfBytes: DUMMY_PDF_BYTES,
      fileBaseName: 'gravitation.pdf',
      rasterizeCrop: async ({ crop }) => {
        activeRasters += 1;
        observedMaxConcurrent = Math.max(observedMaxConcurrent, activeRasters);
        await new Promise((r) => setTimeout(r, 5));
        activeRasters -= 1;
        return {
          imageBytes: new Uint8Array([...VALID_PNG_HEADER, crop.pageNumber]),
          width: 400,
          height: 200,
        };
      },
    });

    expect(observedMaxConcurrent).toBe(1);
    expect(exported.peakLiveCropCount).toBe(1);
    expect(exported.cropCount).toBe(2);
    expect(exported.fileName).toBe('gravitation-markdown.zip');

    // Unzip & verify every Markdown image link exists cleanly inside assets/
    const zip = await JSZip.loadAsync(exported.zipBytes);
    const mdFile = await zip.file('document.md')?.async('string');
    expect(mdFile).toBeTruthy();
    const imageLinks = Array.from(mdFile!.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)).map((m) => m[1]);
    expect(imageLinks).toEqual(['assets/page-1-1.png', 'assets/page-22-1.png']);

    for (const relPath of imageLinks) {
      const entry = zip.file(relPath!);
      expect(entry).toBeTruthy();
      const pngBytes = await entry!.async('uint8array');
      expect(isPngByteHeader(pngBytes)).toBe(true);
    }
  });

  it('rejects ZIP when source is missing, mismatched, crop fails, or aborted while preserving standalone .md', async () => {
    const doc = createPhysicsDocument();
    const cropRegion = createOcrRegion({
      id: 'reg-fail-crop',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: doc.documentFingerprint,
      pageId: 'pg-id-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'complex-table',
      bbox: { x: 80, y: 200, width: 320, height: 160 },
    });

    // Missing PDF
    await expect(
      exportOcrMarkdownZip({
        ocrResult: doc,
        regions: [cropRegion],
        pdfBytes: null,
      }),
    ).rejects.toMatchObject({
      code: 'SOURCE_PDF_MISSING',
      failedRegionIds: ['reg-fail-crop'],
      standaloneAvailable: true,
    } satisfies Partial<OcrMarkdownZipExportError>);

    // Source mismatch
    await expect(
      exportOcrMarkdownZip({
        ocrResult: doc,
        regions: [cropRegion],
        pdfBytes: DUMMY_PDF_BYTES,
        sourceFingerprintMismatch: true,
      }),
    ).rejects.toMatchObject({
      code: 'SOURCE_PDF_MISMATCH',
      failedRegionIds: ['reg-fail-crop'],
      standaloneAvailable: true,
    } satisfies Partial<OcrMarkdownZipExportError>);

    // Failed crop rasterizer names exact region
    await expect(
      exportOcrMarkdownZip({
        ocrResult: doc,
        regions: [cropRegion],
        pdfBytes: DUMMY_PDF_BYTES,
        rasterizeCrop: async () => {
          throw new Error('Corrupt page stream');
        },
      }),
    ).rejects.toThrow(/reg-fail-crop/);

    // Cancellation delivers no half-built ZIP
    const abortController = new AbortController();
    const abortPromise = exportOcrMarkdownZip({
      ocrResult: doc,
      regions: [cropRegion],
      pdfBytes: DUMMY_PDF_BYTES,
      signal: abortController.signal,
      rasterizeCrop: async () => {
        abortController.abort();
        return VALID_PNG_HEADER;
      },
    });
    await expect(abortPromise).rejects.toMatchObject({
      code: 'ABORTED',
    } satisfies Partial<OcrMarkdownZipExportError>);
  });

  it('enforces Phase 1 coverage modes and adaptive crop scale bounds', () => {
    expect(computeMarkdownZipCropScale({ x: 0, y: 0, width: 200, height: 40 })).toBe(3.5);
    expect(computeMarkdownZipCropScale({ x: 0, y: 0, width: 4000, height: 4000 }, 3.5, 16_000_000)).toBe(1);

    const usableDoc: OcrDocumentResult = {
      documentFingerprint: 'fp-partial',
      createdAt: '2026-11-28T00:00:00.000Z',
      engineId: 'tesseract-js',
      profileId: 'balanced',
      diagnostics: [],
      pages: [createPhysicsDocument().pages[0]!],
      coverage: {
        schemaVersion: 1,
        documentFingerprint: 'fp-partial',
        scope: 'all',
        requestedPageIndexes: [0, 1],
        verified: true,
        outcomes: [
          { pageIndex: 0, pageNumber: 1, status: 'completed', sourceKind: 'ocr', usableOutput: true },
          { pageIndex: 1, pageNumber: 2, status: 'failed', sourceKind: 'none', usableOutput: false, errorMessage: 'Timed out' },
        ],
        counts: {
          requested: 2,
          completed: 1,
          blank: 0,
          failed: 1,
          timedOut: 0,
          cancelled: 0,
          pending: 0,
          incomplete: 1,
          usable: 1,
        },
        terminalState: 'partial',
      },
    };

    const partialResult = exportOcrMarkdownZip({
      ocrResult: usableDoc,
      regions: [],
      pdfBytes: DUMMY_PDF_BYTES,
      fileBaseName: 'gravitation',
      useWorker: false,
    });
    return partialResult.then((res) => {
      expect(res.isPartial).toBe(true);
      expect(res.fileName).toBe('gravitation-partial-markdown.zip');
      expect(res.documentMarkdown).toContain('Incomplete (OCR failed');
      expect(res.cropCount).toBe(0);
    });
  });
});
