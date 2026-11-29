import { describe, it, expect } from 'vitest';
import {
  exportOcrToMarkdown,
  exportOcrToJson,
  exportOcrToPlainText,
  formatTableBlockToMarkdown,
  projectOcrToMarkdownDocument,
} from '../ocrStructuredDocumentExporter';
import { applyOcrCorrectionsToDocument, createOcrCorrection } from '../../ocrCorrections';
import type { OcrDocumentResult, OcrTableBlock } from '../../types';

describe('ocrStructuredDocumentExporter', () => {
  const sampleTable: OcrTableBlock = {
    id: 'table-1',
    type: 'table',
    rect: { x: 50, y: 150, width: 400, height: 100 },
    rows: [
      {
        id: 'row-0',
        cells: [
          { id: 'c0_0', text: 'Index', confidence: 0.99, bbox: { x: 50, y: 150, width: 100, height: 25 } },
          { id: 'c0_1', text: 'Value', confidence: 0.99, bbox: { x: 150, y: 150, width: 100, height: 25 } },
          { id: 'c0_2', text: 'Change', confidence: 0.99, bbox: { x: 250, y: 150, width: 100, height: 25 } },
        ],
      },
      {
        id: 'row-1',
        cells: [
          { id: 'c1_0', text: 'NIFTY 50', confidence: 0.95, bbox: { x: 50, y: 175, width: 100, height: 25 } },
          { id: 'c1_1', text: '24,148.20', confidence: 0.98, bbox: { x: 150, y: 175, width: 100, height: 25 } },
          { id: 'c1_2', text: '▲ 0.56%', confidence: 0.95, bbox: { x: 250, y: 175, width: 100, height: 25 } },
        ],
      },
      {
        id: 'row-2',
        cells: [
          { id: 'c2_0', text: 'SENSEX', confidence: 0.96, bbox: { x: 50, y: 200, width: 100, height: 25 } },
          { id: 'c2_1', text: '79,402.29', confidence: 0.97, bbox: { x: 150, y: 200, width: 100, height: 25 } },
          { id: 'c2_2', text: '▲ 0.53%', confidence: 0.96, bbox: { x: 250, y: 200, width: 100, height: 25 } },
        ],
      },
    ],
  };

  const sampleResult: OcrDocumentResult & { confidenceSummary?: unknown } = {
    documentFingerprint: 'doc-export-test',
    createdAt: '2026-11-23T00:00:00.000Z',
    engineId: 'tesseract.js',
    profileId: 'default',
    diagnostics: [],
    pages: [
      {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        width: 612,
        height: 792,
        blocks: [
          {
            id: 'h1',
            type: 'heading',
            text: 'Market Summary Report',
            rect: { x: 50, y: 40, width: 500, height: 30 },
          },
          {
            id: 'p1',
            type: 'paragraph',
            text: 'Markets opened strongly on Monday following positive global cues.',
            rect: { x: 50, y: 90, width: 500, height: 40 },
          },
          sampleTable,
          {
            id: 'eq1',
            type: 'equation',
            latex: 'E = mc^2',
            text: 'E = mc^2',
            rect: { x: 50, y: 270, width: 200, height: 40 },
          },
        ],
      },
      {
        status: 'complete',
        pageIndex: 1,
        pageNumber: 2,
        width: 612,
        height: 792,
        blocks: [
          {
            id: 'p2',
            type: 'paragraph',
            text: 'Concluding remarks on fiscal performance.',
            rect: { x: 50, y: 50, width: 500, height: 30 },
          },
        ],
      },
    ],
  };

  describe('formatTableBlockToMarkdown', () => {
    it('formats OcrTableBlock into standard GFM markdown table', () => {
      const md = formatTableBlockToMarkdown(sampleTable);
      expect(md).toContain('| Index | Value | Change |');
      expect(md).toContain('| :--- | :--- | :--- |');
      expect(md).toContain('| NIFTY 50 | 24,148.20 | ▲ 0.56% |');
      expect(md).toContain('| SENSEX | 79,402.29 | ▲ 0.53% |');
    });

    it('returns empty string for table without rows', () => {
      expect(formatTableBlockToMarkdown({ id: 't-empty', type: 'table', rect: { x: 0, y: 0, width: 0, height: 0 }, rows: [] })).toBe('');
    });
  });

  describe('exportOcrToMarkdown', () => {
    it('exports multi-page document into structured Markdown', () => {
      const md = exportOcrToMarkdown(sampleResult);

      expect(md).toContain('## Page 1');
      expect(md).toContain('### Market Summary Report');
      expect(md).toContain('Markets opened strongly on Monday');
      expect(md).toContain('| NIFTY 50 | 24,148.20 | ▲ 0.56% |');
      expect(md).toContain('$$\nE = mc^2\n$$');
      expect(md).toContain('---');
      expect(md).toContain('## Page 2');
      expect(md).toContain('Concluding remarks on fiscal performance.');
    });

    it('returns empty string for empty results', () => {
      expect(exportOcrToMarkdown({
        documentFingerprint: 'empty',
        createdAt: '2026-11-23T00:00:00.000Z',
        engineId: 'tesseract.js',
        profileId: 'default',
        diagnostics: [],
        pages: [],
      })).toBe('');
    });
  });

  describe('exportOcrToJson', () => {
    it('serializes document into schema-compliant JSON AST', () => {
      const jsonStr = exportOcrToJson(sampleResult, { pretty: true });
      const parsed = JSON.parse(jsonStr);

      expect(parsed.schemaVersion).toBe('pdfhub-ocr-ast-v1');
      expect(parsed.documentFingerprint).toBe('doc-export-test');
      expect(parsed.pageCount).toBe(2);
      expect(parsed.pages).toHaveLength(2);

      const page0 = parsed.pages[0];
      expect(page0.blocks).toHaveLength(4);
      expect(page0.blocks[0].type).toBe('heading');
      expect(page0.blocks[0].text).toBe('Market Summary Report');

      // Table block verification in AST
      const tableBlock = page0.blocks[2];
      expect(tableBlock.type).toBe('table');
      expect(tableBlock.tableData.rowCount).toBe(3);
      expect(tableBlock.tableData.columnCount).toBe(3);
      expect(tableBlock.tableData.rows[1][0].text).toBe('NIFTY 50');
    });
  });

  describe('physical source page numbers and coverage markers', () => {
    it('preserves physical source page numbers (22, 26, 45) for noncontiguous selections across Markdown, JSON, and plain text', () => {
      const sparseResult: OcrDocumentResult = {
        documentFingerprint: 'doc-sparse',
        createdAt: '2026-11-27T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 21,
            pageNumber: 1,
            width: 612,
            height: 792,
            blocks: [
              { id: 'b22', type: 'paragraph', text: 'Kepler law witness.', rect: { x: 10, y: 10, width: 100, height: 20 } },
            ],
          },
          {
            status: 'complete',
            pageIndex: 25,
            pageNumber: 2,
            width: 612,
            height: 792,
            blocks: [
              { id: 'b26', type: 'paragraph', text: 'Post-cutoff witness.', rect: { x: 10, y: 10, width: 100, height: 20 } },
            ],
          },
          {
            status: 'complete',
            pageIndex: 44,
            pageNumber: 3,
            width: 612,
            height: 792,
            blocks: [
              { id: 'b45', type: 'paragraph', text: 'Final answer witness.', rect: { x: 10, y: 10, width: 100, height: 20 } },
            ],
          },
        ],
      };

      const md = exportOcrToMarkdown(sparseResult);
      expect(md).toContain('## Page 22');
      expect(md).toContain('## Page 26');
      expect(md).toContain('## Page 45');
      expect(md).not.toContain('## Page 1');

      const parsed = JSON.parse(exportOcrToJson(sparseResult));
      expect(parsed.pages.map((p: { pageIndex: number; pageNumber: number }) => [p.pageIndex, p.pageNumber])).toEqual([
        [21, 22],
        [25, 26],
        [44, 45],
      ]);

      const txt = exportOcrToPlainText(sparseResult);
      expect(txt).toContain('=== Page 22 (1 of 3) ===');
      expect(txt).toContain('=== Page 26 (2 of 3) ===');
      expect(txt).toContain('=== Page 45 (3 of 3) ===');
    });

    it('includes failed, timed-out, blank, and missing physical pages from coverage metadata', () => {
      const partialResult: OcrDocumentResult = {
        documentFingerprint: 'doc-partial-coverage',
        createdAt: '2026-11-27T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 612,
            height: 792,
            blocks: [{ id: 'p1', type: 'paragraph', text: 'Page one text.', rect: { x: 10, y: 10, width: 100, height: 20 } }],
          },
        ],
        coverage: {
          schemaVersion: 1,
          documentFingerprint: 'doc-partial-coverage',
          scope: 'all',
          requestedPageIndexes: [0, 1, 2, 3],
          verified: true,
          outcomes: [
            { pageIndex: 0, pageNumber: 1, status: 'completed', sourceKind: 'ocr', usableOutput: true },
            { pageIndex: 1, pageNumber: 2, status: 'blank', sourceKind: 'blank-page', usableOutput: true },
            { pageIndex: 2, pageNumber: 3, status: 'timed-out', sourceKind: 'none', usableOutput: false, errorMessage: 'Batch timed out after 90000ms.' },
            { pageIndex: 3, pageNumber: 4, status: 'failed', sourceKind: 'none', usableOutput: false, errorMessage: 'Worker crash.' },
          ],
          counts: {
            requested: 4,
            completed: 1,
            blank: 1,
            failed: 1,
            timedOut: 1,
            cancelled: 0,
            pending: 0,
            incomplete: 2,
            usable: 2,
          },
          terminalState: 'partial',
        },
      };

      const md = exportOcrToMarkdown(partialResult);
      expect(md).toContain('## Page 1');
      expect(md).toContain('Page one text.');
      expect(md).toContain('## Page 2');
      expect(md).toContain('Blank source page');
      expect(md).toContain('## Page 3');
      expect(md).toContain('OCR timed out');
      expect(md).toContain('## Page 4');
      expect(md).toContain('Worker crash');
    });
  });

  describe('exportOcrToPlainText', () => {
    it('exports multi-page document into clean plain text with banners and aligned table', () => {
      const text = exportOcrToPlainText(sampleResult);

      expect(text).toContain('=== Page 1 of 2 ===');
      expect(text).toContain('Market Summary Report');
      expect(text).toContain('NIFTY 50');
      expect(text).toContain('24,148.20');
      expect(text).toContain('=== Page 2 of 2 ===');
      expect(text).toContain('Concluding remarks on fiscal performance.');
    });

    it('exports upside-down PDF-space blocks in reading order once viewportTransform is present while preserving IDs and PDF bounds in JSON', () => {
      const pdfSpacePageResult: OcrDocumentResult = {
        documentFingerprint: 'doc-pdf-space-export',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 468,
            height: 720,
            geometryProvenance: 'pdf-user-space-v2',
            viewportTransform: [1, 0, 0, -1, 0, 720],
            blocks: [
              {
                id: 'blk-footer',
                type: 'paragraph',
                text: 'Chapter 11 Gravitation 103',
                rect: { x: 80, y: 26, width: 180, height: 16 },
              },
              {
                id: 'blk-body',
                type: 'paragraph',
                text: '11.1 Introduction to gravitation.',
                rect: { x: 80, y: 490, width: 300, height: 40 },
              },
              {
                id: 'blk-title',
                type: 'heading',
                text: 'Chapter Eleven Gravitation',
                rect: { x: 80, y: 568, width: 250, height: 28 },
              },
            ],
          },
        ],
      };

      const md = exportOcrToMarkdown(pdfSpacePageResult);
      expect(md.indexOf('Chapter Eleven Gravitation')).toBeLessThan(md.indexOf('11.1 Introduction'));
      expect(md.indexOf('11.1 Introduction')).toBeLessThan(md.indexOf('Chapter 11 Gravitation 103'));

      const json = JSON.parse(exportOcrToJson(pdfSpacePageResult)) as {
        pages: Array<{
          viewportTransform?: number[];
          blocks: Array<{ id: string; bbox: { x: number; y: number; width: number; height: number } }>;
        }>;
      };
      expect(json.pages[0]?.viewportTransform).toEqual([1, 0, 0, -1, 0, 720]);
      expect(json.pages[0]?.blocks.map((b) => b.id)).toEqual([
        'blk-title',
        'blk-body',
        'blk-footer',
      ]);
      expect(json.pages[0]?.blocks[0]?.bbox).toEqual({ x: 80, y: 568, width: 250, height: 28 });
    });
  });

  describe('Phase 4 structured Markdown projection & edge cases', () => {
    it('enforces correction precedence (explicit block > line > word) while preserving recognition data and correction IDs', () => {
      const doc: OcrDocumentResult = {
        documentFingerprint: 'doc-corr-precedence',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 600,
            height: 800,
            words: [
              { id: 'w-a1', pageIndex: 0, text: 'rawA1', normalizedText: 'rawa1', confidence: 0.5, bbox: { x: 40, y: 100, width: 40, height: 12 }, lineId: 'l-a', blockId: 'b-a' },
              { id: 'w-a2', pageIndex: 0, text: 'rawA2', normalizedText: 'rawa2', confidence: 0.9, bbox: { x: 90, y: 100, width: 40, height: 12 }, lineId: 'l-a', blockId: 'b-a' },
              { id: 'w-b1', pageIndex: 0, text: 'rawB1', normalizedText: 'rawb1', confidence: 0.5, bbox: { x: 40, y: 150, width: 40, height: 12 }, lineId: 'l-b', blockId: 'b-b' },
              { id: 'w-b2', pageIndex: 0, text: 'rawB2', normalizedText: 'rawb2', confidence: 0.9, bbox: { x: 90, y: 150, width: 40, height: 12 }, lineId: 'l-b', blockId: 'b-b' },
            ],
            lines: [
              { id: 'l-a', pageIndex: 0, text: 'rawA1 rawA2', confidence: 0.7, bbox: { x: 40, y: 100, width: 100, height: 12 }, wordIds: ['w-a1', 'w-a2'], blockId: 'b-a' },
              { id: 'l-b', pageIndex: 0, text: 'rawB1 rawB2', confidence: 0.7, bbox: { x: 40, y: 150, width: 100, height: 12 }, wordIds: ['w-b1', 'w-b2'], blockId: 'b-b' },
            ],
            blocks: [
              {
                id: 'b-a',
                type: 'paragraph',
                text: 'rawA1 rawA2',
                rect: { x: 40, y: 100, width: 120, height: 16 },
                lineIds: ['l-a'],
                wordIds: ['w-a1', 'w-a2'],
              },
              {
                id: 'b-b',
                type: 'paragraph',
                text: 'rawB1 rawB2',
                rect: { x: 40, y: 150, width: 120, height: 16 },
                lineIds: ['l-b'],
                wordIds: ['w-b1', 'w-b2'],
              },
            ],
          },
        ],
      };

      const corrections = [
        createOcrCorrection({
          id: 'corr-word-a1',
          documentFingerprint: 'doc-corr-precedence',
          pageIndex: 0,
          targetId: 'w-a1',
          targetType: 'word',
          originalText: 'rawA1',
          correctedText: 'FixedWordA1',
          bbox: { x: 40, y: 100, width: 40, height: 12 },
        }),
        createOcrCorrection({
          id: 'corr-word-b1',
          documentFingerprint: 'doc-corr-precedence',
          pageIndex: 0,
          targetId: 'w-b1',
          targetType: 'word',
          originalText: 'rawB1',
          correctedText: 'WordShouldLoseToBlock',
          bbox: { x: 40, y: 150, width: 40, height: 12 },
        }),
        createOcrCorrection({
          id: 'corr-line-b',
          documentFingerprint: 'doc-corr-precedence',
          pageIndex: 0,
          targetId: 'l-b',
          targetType: 'line',
          originalText: 'rawB1 rawB2',
          correctedText: 'LineShouldLoseToBlock',
          bbox: { x: 40, y: 150, width: 100, height: 12 },
        }),
        createOcrCorrection({
          id: 'corr-block-b',
          documentFingerprint: 'doc-corr-precedence',
          pageIndex: 0,
          targetId: 'b-b',
          targetType: 'block',
          originalText: 'rawB1 rawB2',
          correctedText: 'Explicit Block B Wins',
          bbox: { x: 40, y: 150, width: 120, height: 16 },
        }),
      ];

      const corrected = applyOcrCorrectionsToDocument(doc, corrections);
      const projected = projectOcrToMarkdownDocument(corrected, { corrections });

      expect(projected.markdown).toContain('FixedWordA1 rawA2');
      expect(projected.markdown).toContain('Explicit Block B Wins');
      expect(projected.markdown).not.toContain('WordShouldLoseToBlock');
      expect(projected.markdown).not.toContain('LineShouldLoseToBlock');

      // Recognition data & correction IDs remain intact
      expect(doc.pages[0]!.words![0]!.text).toBe('rawA1');
      expect(corrected.pages[0]!.words).toHaveLength(4);
      expect(projected.pages[0]!.blocks[0]!.correctionIds).toContain('corr-word-a1');
      expect(projected.pages[0]!.blocks[1]!.correctionIds).toContain('corr-block-b');

      const jsonAst = JSON.parse(exportOcrToJson(corrected)) as {
        correctionIds?: string[];
        pages: Array<{ correctionIds?: string[] }>;
      };
      expect(jsonAst.correctionIds).toEqual(
        expect.arrayContaining(['corr-word-a1', 'corr-block-b']),
      );
      expect(jsonAst.pages[0]?.correctionIds).toContain('corr-block-b');
    });

    it('projects split headings, wrapped prose, numbered exercises, and captions conservatively', () => {
      const scanDoc: OcrDocumentResult = {
        documentFingerprint: 'doc-structure',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 500,
            height: 750,
            lines: [
              { id: 'l-h1', pageIndex: 0, text: 'CHAPTER 11', confidence: 0.98, bbox: { x: 100, y: 60, width: 120, height: 16 }, wordIds: [] },
              { id: 'l-h2', pageIndex: 0, text: 'GRAVITATION', confidence: 0.98, bbox: { x: 100, y: 80, width: 130, height: 16 }, wordIds: [] },
              { id: 'l-sec', pageIndex: 0, text: '11.1 INTRODUCTION', confidence: 0.97, bbox: { x: 40, y: 150, width: 180, height: 14 }, wordIds: [] },
              { id: 'l-p1', pageIndex: 0, text: 'Every particle in the universe attracts', confidence: 0.95, bbox: { x: 40, y: 174, width: 320, height: 12 }, wordIds: [] },
              { id: 'l-p2', pageIndex: 0, text: 'every other particle with a force.', confidence: 0.95, bbox: { x: 40, y: 190, width: 240, height: 12 }, wordIds: [] },
              { id: 'l-cap', pageIndex: 0, text: 'Fig. 11.1 Forces between two point masses.', confidence: 0.94, bbox: { x: 60, y: 240, width: 260, height: 12 }, wordIds: [] },
              { id: 'l-ex-hdr', pageIndex: 0, text: 'EXERCISES', confidence: 0.96, bbox: { x: 40, y: 290, width: 90, height: 14 }, wordIds: [] },
              { id: 'l-ex1a', pageIndex: 0, text: '1. Find the gravitational force between two spheres', confidence: 0.95, bbox: { x: 40, y: 315, width: 320, height: 12 }, wordIds: [] },
              { id: 'l-ex1b', pageIndex: 0, text: 'separated by one meter.', confidence: 0.95, bbox: { x: 56, y: 330, width: 160, height: 12 }, wordIds: [] },
              { id: 'l-ex2', pageIndex: 0, text: '2. Calculate the acceleration due to gravity.', confidence: 0.95, bbox: { x: 40, y: 350, width: 290, height: 12 }, wordIds: [] },
            ],
            blocks: [
              { id: 'b-h1', type: 'paragraph', text: 'CHAPTER 11', rect: { x: 100, y: 60, width: 120, height: 16 }, lineIds: ['l-h1'] },
              { id: 'b-h2', type: 'paragraph', text: 'GRAVITATION', rect: { x: 100, y: 80, width: 130, height: 16 }, lineIds: ['l-h2'] },
              {
                id: 'b-sec-prose',
                type: 'paragraph',
                text: '11.1 INTRODUCTION Every particle in the universe attracts every other particle with a force.',
                rect: { x: 40, y: 150, width: 320, height: 52 },
                lineIds: ['l-sec', 'l-p1', 'l-p2'],
              },
              { id: 'b-cap', type: 'paragraph', text: 'Fig. 11.1 Forces between two point masses.', rect: { x: 60, y: 240, width: 260, height: 12 }, lineIds: ['l-cap'] },
              { id: 'b-ex-hdr', type: 'paragraph', text: 'EXERCISES', rect: { x: 40, y: 290, width: 90, height: 14 }, lineIds: ['l-ex-hdr'] },
              {
                id: 'b-ex1',
                type: 'paragraph',
                text: '1. Find the gravitational force between two spheres separated by one meter.',
                rect: { x: 40, y: 315, width: 320, height: 27 },
                lineIds: ['l-ex1a', 'l-ex1b'],
              },
              {
                id: 'b-ex2',
                type: 'paragraph',
                text: '2. Calculate the acceleration due to gravity.',
                rect: { x: 40, y: 350, width: 290, height: 12 },
                lineIds: ['l-ex2'],
              },
            ],
          },
        ],
      };

      const projected = projectOcrToMarkdownDocument(scanDoc);
      expect(projected.markdown).toContain('### CHAPTER 11 GRAVITATION');
      expect(projected.markdown).toContain('### 11.1 INTRODUCTION');
      expect(projected.markdown).toContain('Every particle in the universe attracts every other particle with a force.');
      expect(projected.markdown).toContain('*Fig. 11.1 Forces between two point masses.*');
      expect(projected.markdown).toContain('### EXERCISES');
      expect(projected.markdown).toContain('1. Find the gravitational force between two spheres separated by one meter.');
      expect(projected.markdown).toContain('2. Calculate the acceleration due to gravity.');
      expect(projected.stats.headings).toBe(3);
      expect(projected.stats.captions).toBe(1);
      expect(projected.stats.lists).toBe(1);
      expect(projected.stats.paragraphs).toBe(1);
    });

    it('escapes literal Markdown syntax and keeps unverified equation math out of LaTeX delimiters', () => {
      const escapedDoc: OcrDocumentResult = {
        documentFingerprint: 'doc-escape-math',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 500,
            height: 700,
            blocks: [
              {
                id: 'b-special',
                type: 'paragraph',
                text: '# Note with | pipe, a*b, c_d, `code`, [ref], <tag>, and $$raw$$.',
                rect: { x: 40, y: 50, width: 400, height: 20 },
              },
              {
                id: 'b-year',
                type: 'paragraph',
                text: '1905. Relativity transformed classical mechanics.',
                rect: { x: 40, y: 90, width: 320, height: 16 },
              },
              {
                id: 'b-eq-unverified',
                type: 'equation',
                text: 'F = G m1 m2 / r^2 and $x$',
                rect: { x: 40, y: 140, width: 200, height: 24 },
              },
              {
                id: 'b-eq-draft',
                type: 'equation',
                text: 'G = 6.67 x 10^-11',
                latex: 'G = 6.67 \\times 10^{-11}',
                latexVerified: false,
                rect: { x: 40, y: 180, width: 200, height: 24 },
              },
            ],
          },
        ],
      };

      const projected = projectOcrToMarkdownDocument(escapedDoc);
      expect(projected.markdown).toContain('\\# Note with \\| pipe, a\\*b, c\\_d, \\`code\\`, \\[ref\\], \\<tag\\>, and \\$\\$raw\\$\\$.');
      expect(projected.markdown).toContain('1905\\. Relativity transformed classical mechanics.');
      expect(projected.markdown).toContain('> [Equation review needed (Page 1, id: b-eq-unverified): F = G m1 m2 / r^2 and \\$x\\$]');
      expect(projected.markdown).toContain('> [Equation review needed (Page 1, id: b-eq-draft): G = 6.67 x 10^-11]');
      expect(projected.markdown).not.toMatch(/(?<!\\)\$\$/);
      expect(projected.stats.reviewMarkers).toBe(2);
      expect(projected.stats.confirmedEquations).toBe(0);
      expect(projected.cropCandidates).toHaveLength(2);
      expect(projected.cropCandidates.every((c) => c.kind === 'equation')).toBe(true);
    });

    it('rejects false and one-row tables without dropping source lines while serializing valid rectangular tables', () => {
      const tableDoc: OcrDocumentResult = {
        documentFingerprint: 'doc-tables',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: [
          {
            status: 'complete',
            pageIndex: 0,
            pageNumber: 1,
            width: 500,
            height: 750,
            blocks: [
              {
                id: 'tbl-kepler-one-row',
                type: 'table',
                rect: { x: 40, y: 60, width: 420, height: 40 },
                rows: [
                  {
                    id: 'r-k1',
                    cells: [
                      { id: 'c-k1', text: 'Kepler Third Law', confidence: 0.9, bbox: { x: 40, y: 60, width: 150, height: 40 } },
                      { id: 'c-k2', text: 'T^2 ∝ r^3', confidence: 0.85, bbox: { x: 250, y: 60, width: 180, height: 40 } },
                    ],
                  },
                ],
              },
              {
                id: 'tbl-false-prose',
                type: 'table',
                rect: { x: 40, y: 140, width: 420, height: 50 },
                rows: [
                  {
                    id: 'r-fp1',
                    cells: [
                      { id: 'c-fp1a', text: 'Consider a uniform circular ring', confidence: 0.92, bbox: { x: 40, y: 140, width: 200, height: 20 } },
                      { id: 'c-fp1b', text: 'of radius a and total mass M', confidence: 0.92, bbox: { x: 250, y: 140, width: 200, height: 20 } },
                    ],
                  },
                  {
                    id: 'r-fp2',
                    cells: [
                      { id: 'c-fp2a', text: 'placed symmetrically in front of', confidence: 0.92, bbox: { x: 40, y: 170, width: 200, height: 20 } },
                      { id: 'c-fp2b', text: 'the chosen observation axis.', confidence: 0.92, bbox: { x: 250, y: 170, width: 200, height: 20 } },
                    ],
                  },
                ],
              },
              {
                id: 'tbl-valid-rect',
                type: 'table',
                rect: { x: 40, y: 240, width: 420, height: 80 },
                rows: [
                  {
                    id: 'r-v1',
                    cells: [
                      { id: 'c-v1a', text: 'Planet', confidence: 0.98, bbox: { x: 40, y: 240, width: 150, height: 25 } },
                      { id: 'c-v1b', text: 'Period | T', confidence: 0.98, bbox: { x: 220, y: 240, width: 150, height: 25 } },
                    ],
                  },
                  {
                    id: 'r-v2',
                    cells: [
                      { id: 'c-v2a', text: 'Earth', confidence: 0.98, bbox: { x: 40, y: 270, width: 150, height: 25 } },
                      { id: 'c-v2b', text: '1.0 yr', confidence: 0.98, bbox: { x: 220, y: 270, width: 150, height: 25 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      const projected = projectOcrToMarkdownDocument(tableDoc);
      // One-row Kepler table rejected as GFM, lines preserved, marked for Phase 5 crop review
      expect(projected.markdown).toContain('Kepler Third Law T^2 ∝ r^3');
      expect(projected.markdown).toContain('Complex table crop review needed (Page 1, id: tbl-kepler-one-row)');
      expect(projected.cropCandidates.some((c) => c.kind === 'complex-table' && c.sourceBlockIds.includes('tbl-kepler-one-row'))).toBe(true);

      // False prose table rejected cleanly without dropping words or adding crop noise
      expect(projected.markdown).toContain('Consider a uniform circular ring of radius a and total mass M placed symmetrically in front of the chosen observation axis.');

      // Valid rectangular table serialized as GFM with escaped literal pipe
      expect(projected.markdown).toContain('| Planet | Period \\| T |');
      expect(projected.markdown).toContain('| Earth | 1.0 yr |');
      expect(projected.stats.tables).toBe(1);
    });

    it('emits all 45 contiguous physical page labels without truncation', () => {
      const fortyFivePages: OcrDocumentResult = {
        documentFingerprint: 'doc-45p',
        createdAt: '2026-11-28T00:00:00.000Z',
        engineId: 'tesseract-js',
        profileId: 'balanced',
        diagnostics: [],
        pages: Array.from({ length: 45 }, (_, idx) => ({
          status: 'complete' as const,
          pageIndex: idx,
          pageNumber: idx + 1,
          width: 468,
          height: 720,
          blocks: [
            {
              id: `b-${idx + 1}`,
              type: 'paragraph' as const,
              text: `Content for page ${idx + 1}.`,
              rect: { x: 40, y: 600, width: 200, height: 20 },
            },
          ],
        })),
      };

      const md = exportOcrToMarkdown(fortyFivePages);
      for (let pageNumber = 1; pageNumber <= 45; pageNumber += 1) {
        expect(md).toContain(`## Page ${pageNumber}`);
        expect(md).toContain(`Content for page ${pageNumber}.`);
      }
    });
  });
});
