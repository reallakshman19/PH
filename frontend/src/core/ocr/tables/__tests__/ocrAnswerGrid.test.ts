import { describe, expect, it } from 'vitest';
import { projectOcrToMarkdownDocument } from '../../export/ocrMarkdownProjection';
import type { OcrPageResult, OcrTableBlock } from '../../types';
import { assembleAnswerGrid, type AnswerGridCellRead } from '../ocrAnswerGrid';
import { mergeAnswerGrid } from '../ocrAnswerGridRecovery';

function cell(text: string, column: number, top: number): AnswerGridCellRead {
  return { text, column, top, confidence: 0.9, bbox: { x: 20 + 24 * column, y: top, width: 12, height: 6 } };
}

function answerGridFixture() {
  const headings = [cell('IEVELII', 0, 10), cell('ARCHIVES', 0, 90)];
  const reads = [...headings];
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 3; row += 1) reads.push(cell(4 * row + column + 1 + '.b.', column, 20 + row * 10));
    reads.push(cell(column + 1 + '.a.', column, 100));
    if (column < 2) reads.push(cell(column + 5 + '.c.', column, 110));
  }
  return { headings, reads };
}

describe('numbered answer grid recovery', () => {
  it('reads two sections in row order and preserves a partial final row', () => {
    const { headings, reads } = answerGridFixture();
    const result = assembleAnswerGrid(reads, headings);
    expect(result?.map(({ heading }) => heading.text)).toEqual(['LEVEL II', 'ARCHIVES']);
    expect(result?.[1].rows.map((row) => row.map(({ text }) => text))).toEqual([
      ['1. a.', '2. a.', '3. a.', '4. a.'],
      ['5. c.', '6. c.'],
    ]);
  });

  it('rejects a sequence with a missed digit even when the position suggests a number', () => {
    const { headings, reads } = answerGridFixture();
    const corruptedRead = reads.find(({ text }) => text === '11.b.')!;
    corruptedRead.text = '1.b.';
    expect(assembleAnswerGrid(reads, headings)).toBeNull();
  });

  it('exports each group in its own grid and replaces only original content inside the grid', () => {
    const { headings, reads } = answerGridFixture();
    const bbox = { x: 23, y: 23, width: 60, height: 12 };
    const oldGrid: OcrTableBlock = {
      id: 'old-grid', type: 'table', rect: bbox, bbox,
      rows: [{ id: 'old-row', cells: [{ id: 'old-cell', text: 'garbled cells', bbox, confidence: 0.35 }] }],
    };
    const outside = { x: 140, y: 23, width: 80, height: 10 };
    const retained = { id: 'retained', type: 'caption' as const, text: 'Unrelated caption', bbox: outside, rect: outside };
    const page: OcrPageResult = {
      status: 'success', pageNumber: 1, pageIndex: 0, width: 260, height: 220,
      geometryProvenance: 'pdf-user-space-v2', viewportTransform: [1, 0, 0, 1, 0, 0],
      blocks: [oldGrid, retained],
    };
    const recovered = mergeAnswerGrid(page, assembleAnswerGrid(reads, headings)!);
    const document = projectOcrToMarkdownDocument({
      documentFingerprint: 'fixture', createdAt: '2026-01-01T00:00:00Z',
      engineId: 'tesseract-js', profileId: 'default', pages: [recovered], diagnostics: [],
    });
    const markdown = document.pages[0].markdown;

    expect(recovered.blocks).toContain(retained);
    expect(recovered.blocks.some(({ id }) => id === oldGrid.id)).toBe(false);
    expect(markdown).toContain('| LEVEL II |');
    expect(markdown).toContain('| ARCHIVES |');
    expect(markdown.indexOf('| LEVEL II |')).toBeLessThan(markdown.indexOf('| ARCHIVES |'));
    expect(markdown).toContain('| 5. c. | 6. c. |  |  |');
    expect(markdown).not.toContain('garbled cells');
  });
});
