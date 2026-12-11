import { describe, it, expect } from 'vitest';
import { convertOcrDocumentToWriterElements } from '../ocrDocumentToWriterV2';
import { applyOcrCorrectionsToDocument, createOcrCorrection } from '../ocrCorrections';
import type { OcrDocumentResult, OcrTableBlock } from '../types';

describe('ocrDocumentToWriterV2', () => {
  const sampleTable: OcrTableBlock = {
    id: 'tbl-1',
    type: 'table',
    rect: { x: 50, y: 150, width: 300, height: 100 },
    rows: [
      {
        id: 'r1',
        cells: [
          { id: 'c1_1', text: 'Item', confidence: 0.98, bbox: { x: 50, y: 150, width: 150, height: 50 } },
          { id: 'c1_2', text: 'Price', confidence: 0.98, bbox: { x: 200, y: 150, width: 150, height: 50 } },
        ],
      },
      {
        id: 'r2',
        cells: [
          { id: 'c2_1', text: 'Steel Beam', confidence: 0.95, bbox: { x: 50, y: 200, width: 150, height: 50 } },
          { id: 'c2_2', text: '₹ 15,000', confidence: 0.96, bbox: { x: 200, y: 200, width: 150, height: 50 } },
        ],
      },
    ],
  };

  const sampleResult: OcrDocumentResult = {
    documentFingerprint: 'writer-doc-123',
    createdAt: '2026-11-23T00:00:00.000Z',
    engineId: 'tesseract.js',
    profileId: 'default',
    diagnostics: [],
    pages: [
      {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        blocks: [
          {
            id: 'b1',
            type: 'heading',
            text: 'Structural Bill of Quantities',
            confidence: 0.99,
            rect: { x: 50, y: 50, width: 400, height: 30 },
          },
          {
            id: 'b2',
            type: 'paragraph',
            text: 'All quantities verified by engineer.',
            confidence: 0.92,
            rect: { x: 50, y: 90, width: 400, height: 40 },
          },
          sampleTable,
        ],
      },
      {
        status: 'complete',
        pageIndex: 1,
        pageNumber: 2,
        blocks: [
          {
            id: 'b3',
            type: 'paragraph',
            text: 'Sign-off required on delivery.',
            confidence: 0.85,
            rect: { x: 50, y: 50, width: 400, height: 30 },
          },
          {
            id: 'b_low',
            type: 'paragraph',
            text: 'Faint watermark text',
            confidence: 0.40,
            rect: { x: 50, y: 90, width: 200, height: 20 },
          },
        ],
      },
    ],
  };

  it('uses deterministic export identities without reusing independent live insertion identities',()=>{
    const a=convertOcrDocumentToWriterElements(sampleResult,{sourceProjectionNamespace:'export'});
    const b=convertOcrDocumentToWriterElements(sampleResult,{sourceProjectionNamespace:'export'});
    expect(a.elements.map(e=>e.id)).toEqual(b.elements.map(e=>e.id));
    const liveA=convertOcrDocumentToWriterElements(sampleResult),liveB=convertOcrDocumentToWriterElements(sampleResult);
    expect(liveA.elements.some(e=>liveB.elements.some(other=>other.id===e.id))).toBe(false);
    expect(liveA.elements.map(e=>e.plainText)).toEqual(a.elements.map(e=>e.plainText));
  });
  it('handles empty results safely', () => {
    const res = convertOcrDocumentToWriterElements({
      documentFingerprint: 'empty',
      createdAt: '2026-11-23T00:00:00.000Z',
      engineId: 'tesseract.js',
      profileId: 'default',
      diagnostics: [],
      pages: [],
    });
    expect(res.elements).toHaveLength(0);
    expect(res.pageCount).toBe(0);
  });

  it('converts multi-page OCR document into richTextBox and tableBox elements', () => {
    const res = convertOcrDocumentToWriterElements(sampleResult);

    expect(res.pageCount).toBe(2);
    expect(res.convertedBlockCount).toBe(5);
    expect(res.textCount).toBe(4);
    expect(res.tableCount).toBe(1);

    // Verify first page elements
    const p0Elements = res.elements.filter((e) => e.pageIndex === 0);
    expect(p0Elements).toHaveLength(3);

    const headingElem = p0Elements[0];
    expect(headingElem.type).toBe('richTextBox');
    expect(headingElem.plainText).toBe('Structural Bill of Quantities');
    expect(headingElem.documentFingerprint).toBe('writer-doc-123');

    const tableElem = p0Elements[2];
    expect(tableElem.type).toBe('tableBox');
    expect(tableElem.tableData).toBeDefined();
    expect(tableElem.tableData?.columns).toHaveLength(2);
    expect(tableElem.tableData?.rows).toHaveLength(2);
    expect(tableElem.tableData?.rows[1].cells[1].text).toBe('₹ 15,000');
  });

  it('retains low-confidence readings with an advisory warning and no forced output colour', () => {
    const res = convertOcrDocumentToWriterElements(sampleResult, {
      minConfidence: 0.50,
    });

    expect(res.elements).toHaveLength(5);
    const retained = res.elements.find(e => e.plainText === 'Faint watermark text');
    expect(retained).toBeDefined();
    expect(retained?.style.backgroundColor).toBeUndefined();
    expect(res.warnings?.join(' ')).toContain('1 low-confidence block');
  });

  it('respects includeTables and includeText options', () => {
    const noTables = convertOcrDocumentToWriterElements(sampleResult, {
      includeTables: false,
    });
    expect(noTables.tableCount).toBe(0);
    expect(noTables.elements.every((e) => e.type !== 'tableBox')).toBe(true);

    const onlyTables = convertOcrDocumentToWriterElements(sampleResult, {
      includeText: false,
    });
    expect(onlyTables.textCount).toBe(0);
    expect(onlyTables.tableCount).toBe(1);
    expect(onlyTables.elements).toHaveLength(1);
    expect(onlyTables.elements[0].type).toBe('tableBox');
  });

  it('orders rotated PDF-space OCR blocks cleanly via viewportTransform without moving Writer PDF coordinates', () => {
    const rotatedResult: Parameters<typeof convertOcrDocumentToWriterElements>[0] = {
      documentFingerprint: 'doc-rotated-writer',
      createdAt: '2026-11-28T00:00:00.000Z',
      engineId: 'tesseract-js',
      profileId: 'balanced',
      diagnostics: [],
      pages: [
        {
          status: 'complete',
          pageIndex: 0,
          pageNumber: 1,
          width: 620,
          height: 470,
          orientationDeg: 90,
          geometryProvenance: 'pdf-user-space-v2',
          viewportTransform: [0, 1, 1, 0, -100, -70],
          blocks: [
            {
              id: 'b-second',
              type: 'paragraph',
              text: 'Second visual block',
              rect: { x: 240, y: 140, width: 40, height: 180 },
            },
            {
              id: 'b-first',
              type: 'heading',
              text: 'First visual block',
              rect: { x: 100, y: 140, width: 40, height: 180 },
            },
          ],
        },
      ],
    };

    const conversion = convertOcrDocumentToWriterElements(rotatedResult);
    expect(conversion.elements.map((e) => e.plainText)).toEqual([
      'First visual block',
      'Second visual block',
    ]);
    // PDF bounds stay in the exact original PDF coordinate space
    expect(conversion.elements[0]!.rect).toEqual({ x: 100, y: 140, width: 40, height: 180 });
    expect(conversion.elements[1]!.rect).toEqual({ x: 240, y: 140, width: 40, height: 180 });
  });

  it('inserts corrected OCR text without losing PDF rects or table cell updates', () => {
    const corrected = applyOcrCorrectionsToDocument(sampleResult, [
      createOcrCorrection({
        id: 'corr-writer-block',
        documentFingerprint: sampleResult.documentFingerprint,
        pageIndex: 0,
        targetId: 'b2',
        targetType: 'block',
        originalText: 'All quantities verified by engineer.',
        correctedText: 'All quantities confirmed by chief engineer.',
        bbox: { x: 50, y: 90, width: 400, height: 40 },
      }),
      createOcrCorrection({
        id: 'corr-writer-cell',
        documentFingerprint: sampleResult.documentFingerprint,
        pageIndex: 0,
        targetId: 'c2_1',
        targetType: 'tableCell',
        originalText: 'Steel Beam',
        correctedText: 'Galvanized Steel Beam',
        bbox: { x: 50, y: 200, width: 150, height: 50 },
      }),
    ]);

    const res = convertOcrDocumentToWriterElements(corrected);
    expect(res.elements.some((e) => e.plainText?.includes('confirmed by chief engineer'))).toBe(true);
    const tbl = res.elements.find((e) => e.type === 'tableBox');
    expect(tbl?.tableData?.rows[1]?.cells[0]?.text).toBe('Galvanized Steel Beam');
    expect(tbl?.rect).toEqual({ x: 50, y: 150, width: 300, height: 100 });
  });
});
