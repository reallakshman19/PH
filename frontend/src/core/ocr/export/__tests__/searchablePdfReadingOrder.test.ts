import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { OcrBlock, OcrLine, OcrPageResult, OcrWord } from '../../types';
import { exportSearchableOcrPdf } from '../../ocrSearchablePdfExport';

const createPage = (patch?: Partial<OcrPageResult>): OcrPageResult => ({
  status: 'success', pageType: 'scanned', geometryProvenance: 'pdf-user-space-v2', viewportTransform: [1, 0, 0, -1, 0, 800],
  pageNumber: 1, pageIndex: 0, words: [], lines: [], blocks: [], ...patch,
});

function rect(x: number, top: number, width = 42, height = 14) {
  return { x, y: 800 - top - height, width, height };
}

function word(id: string, x: number, top: number): OcrWord {
  return { id, text: id, normalizedText: id.toLowerCase(), pageIndex: 0, confidence: 1, bbox: rect(x, top) };
}

function colLine(id: string, x: number, y: number): { line: OcrLine; words: OcrWord[] } {
  const words = [word(id + 'A', x, y), word(id + 'B', x + 52, y), word(id + 'C', x + 104, y)];
  return {
    words,
    line: { id, text: words.map(w => w.text).join(' '), pageIndex: 0, confidence: 1, bbox: rect(x, y, 148), wordIds: words.map(w => w.id) },
  };
}

const left = [colLine('LEFTONE', 32, 45), colLine('LEFTTWO', 32, 86), colLine('LEFTTHREE', 32, 127)];
const right = [colLine('RIGHTONE', 320, 58), colLine('RIGHTTWO', 320, 99), colLine('RIGHTTHREE', 320, 140)];
const rawColumns = [left[0], right[0], left[1], right[1], left[2], right[2]];
const columnWords = rawColumns.flatMap(l => l.words);
const columnLines = rawColumns.map(l => l.line);
const columnExpected = [
  'LEFTONEA LEFTONEB LEFTONEC LEFTTWOA LEFTTWOB LEFTTWOC LEFTTHREEA LEFTTHREEB LEFTTHREEC',
  'RIGHTONEA RIGHTONEB RIGHTONEC RIGHTTWOA RIGHTTWOB RIGHTTWOC RIGHTTHREEA RIGHTTHREEB RIGHTTHREEC',
].join(' ');
const tableWords = [
  word('HEADER', 32, 26),
  word('CELLA', 52, 90), word('CELLC', 52, 144), word('CELLB', 220, 90), word('CELLD', 220, 144),
  word('FOOTER', 32, 225),
];
const tableExpected = 'HEADER CELLA CELLB CELLC CELLD FOOTER';
const table: OcrBlock = {
  id: 'table', type: 'table', rect: rect(32, 70, 330, 114), wordIds: ['CELLA', 'CELLB', 'CELLC', 'CELLD'],
  rows: [124, 70].map((top, i) => ({
    id: 'row' + i,
    cells: [195, 32].map((x, j) => ({ id: 'cell' + j, bbox: rect(x, top, 162, 53), confidence: 1, text: '' })),
  })),
};

async function scanBytes() {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]).drawRectangle({ x: 25, y: 20, width: 490, height: 700, color: rgb(.9, .91, .92), borderWidth: 1 });
  return pdf.save();
}

async function replay(page: OcrPageResult, layerMode: 'word' | 'line' = 'word', evidence?: string) {
  const pdfBytes = await scanBytes();
  const before = pdfBytes.slice();
  const result = await exportSearchableOcrPdf({
    pdfBytes, ocrResult: { pages: [page], diagnostics: [], documentFingerprint: 'layout-fixture', createdAt: '2026-01-01T00:00:00Z', engineId: 'fixture', profileId: 'fixture' }, layerMode,
  });
  expect(pdfBytes).toEqual(before);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: result.bytes.slice(), useSystemFonts: true }).promise;
  try {
    const content = await (await doc.getPage(1)).getTextContent({ disableNormalization: true });
    const items = content.items.flatMap(item => 'str' in item && item.str.trim() ? [item] : []);
    if (evidence && process.env.PDFHUB_ORDER_EVIDENCE_DIR) {
      const dest = process.env.PDFHUB_ORDER_EVIDENCE_DIR;
      await writeFile(join(dest, evidence + '-source.pdf'), before);
      await writeFile(join(dest, evidence + '-export.pdf'), result.bytes);
    }
    return { result, order: items.map(item => item.str).join(' ').replace(/\s+/gu, ' ').trim(), items };
  } finally { await doc.destroy(); }
}

describe('searchable PDF export reading order', () => {
  it.each(['word', 'line'] as const)('reopens two independently authored lanes in column-major order (%s)', async mode => {
    const page = createPage({ words: columnWords, lines: columnLines });
    const before = JSON.stringify(page);
    const { order, result } = await replay(page, mode, 'lanes-' + mode);
    expect(order).toBe(columnExpected);
    expect(result.embeddedTextItemCount).toBe(mode === 'word' ? 18 : 6);
    expect(result.skippedTextItemCount).toBe(0);
    expect(JSON.stringify(page)).toBe(before);
  });

  it('reopens regular row-owned table in row-major order without moving text', async () => {
    const { order, items } = await replay(createPage({ words: tableWords, blocks: [table] }), 'word', 'table');
    expect(order).toBe(tableExpected);
    const cellB = items.find(item => item.str.trim() === 'CELLB');
    expect(cellB?.transform.slice(4)).toEqual([220, 696]);
  });

  it('preserves unproven mixed, native, legacy, rotated, or partially recognized sequences', async () => {
    for (const patch of [
      { pageType: 'mixed' }, { status: 'partial' }, { viewportTransform: undefined }, { viewportTransform: [0, 1, 1, 0, 0, 0] },
      { words: [...columnWords, { ...word('Native', 0, 0), source: 'native-pdf' }] },
    ] as Partial<OcrPageResult>[]) {
      const { order } = await replay(createPage({ words: columnWords, lines: columnLines, ...patch }));
      expect(order).toBe(columnWords.map(w => w.text).join(' '));
    }
  });

  it('preserves stream order when one OCR token crosses table cell boundaries', async () => {
    const crossing = tableWords.slice();
    crossing[1] = { ...crossing[1], bbox: rect(171, 90, 80) };
    const { order } = await replay(createPage({ words: crossing, blocks: [table] }));
    expect(order).toBe(tableWords.map(w => w.text).join(' '));
  });

  it('does not misclassify equal-height two-column schedules as prose', async () => {
    const paired = [0, 1, 2].flatMap(i => [left[i], colLine(right[i].line.id, 320, 45 + 41 * i)]);
    const { order } = await replay(createPage({ words: paired.flatMap(l => l.words), lines: paired.map(l => l.line) }));
    expect(order).toBe(paired.flatMap(l => l.words).map(w => w.text).join(' '));
  });
});
