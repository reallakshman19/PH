import { planBlankWriterFlow } from './flattenedPdfExport';
import { createBlankWriterDocumentMeta } from '../writerDocumentMode';
import type { WriterElementV2 } from '../types';
import { describe, expect, it } from 'vitest';
import type { WriterTableData } from '../types';
import { allocateApprovedWriterTableFrames, allocateWriterTableFrames, getWriterTableFlowGroups } from './writerTableFlowAllocator';

function table(n: number): WriterTableData {
  return { columns: [{ id: 'left' }, { id: 'right' }], rows: Array.from({ length: n }, (_, r) => ({
    id: `row-${r}`, cells: [0, 1].map(c => ({ id: `${r}-${c}`, text: '' })),
  })) };
}
function vertical(data: WriterTableData, row: number, column: number, rowSpan: number) {
  data.rows[row].cells[column].rowSpan = rowSpan;
  for (let r = row + 1; r < row + rowSpan; r++) {
    data.rows[r].cells[column].mergedInto = { rowIndex: row, columnIndex: column };
  }
}

describe('table flow allocation', () => {
  it('keeps transitive merge groups contiguous and repeats header space on each page', () => {
    const data = table(7);
    vertical(data, 2, 0, 2);
    vertical(data, 3, 1, 2);
    const groups = getWriterTableFlowGroups(data);
    expect(groups).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }]);
    expect(allocateWriterTableFrames(groups, [20, 20, 20, 20, 20, 20, 20], 20, 80, 100)).toEqual([
      { start: 0, end: 2, height: 60 }, { start: 2, end: 6, height: 100 }, { start: 6, end: 7, height: 40 },
    ]);
  });
  it('skips a short first slot without leaving an orphan header, and identifies the oversized group', () => {
    const data = table(3);
    vertical(data, 0, 0, 2);
    const groups = getWriterTableFlowGroups(data);
    expect(allocateWriterTableFrames(groups, [15, 30, 20], 16, 18, 90)).toEqual([
      { start: 0, end: 0, height: 0 }, { start: 0, end: 3, height: 81 },
    ]);
    expect(() => allocateWriterTableFrames(groups, [37, 39, 20], 16, 18, 90)).toThrow(/Merged rows 1–2 cannot fit/);
  });
  it('keeps the next merge intact through a short approved slot and reports the exact unplaced range', () => {
    const data = table(5);
    vertical(data, 1, 0, 3);
    const g = getWriterTableFlowGroups(data);
    const partial = allocateApprovedWriterTableFrames(g, [20,20,20,20,20], 15, [45,45]);
    expect(partial).toEqual({
      frames: [{ start: 0, end: 1, height: 35 }, { start: 1, end: 1, height: 0 }],
      unplacedRows: { first: 2, last: 5 },
    });
    const fits = allocateApprovedWriterTableFrames(g, [20,20,20,20,20], 15, [45,45,95]);
    expect(fits.frames[2]).toEqual({ start: 1, end: 5, height: 95 });
    expect(fits.unplacedRows).toBeNull();
  });
  it('rejects bad references or covered text rather than dropping a cell', () => {
    const data = table(3);
    vertical(data, 0, 0, 2);
    data.rows[1].cells[0].text = 'KEEP ME';
    expect(() => getWriterTableFlowGroups(data)).toThrow(/covered cell has text/);
    data.rows[1].cells[0].text = '';
    data.rows[1].cells[0].mergedInto = { rowIndex: 0, columnIndex: 1 };
    expect(() => getWriterTableFlowGroups(data)).toThrow(/invalid merged cell/);
  });
  it('grows a multiline row and fits an oversized row on a fresh continuation page', async () => {
    const data = table(2);
    data.rows[0].cells[0].text = 'LINE-A\nLINE-B\nLINE-C';
    const source: WriterElementV2 = { id: 'table', documentFingerprint: 'test', type: 'tableBox', pageIndex: 0,
      flowToPages: true, rect: { x: 65, y: 580, width: 350, height: 105 }, style: { fontSize: 12, padding: 4, zIndex: 1 },
      hidden: false, locked: false, createdAt: '', updatedAt: '', tableData: data,
    };
    const meta = createBlankWriterDocumentMeta();
    const flow = await planBlankWriterFlow(meta, [source]);
    expect(flow?.fragments[0].table?.data.heights[0]).toBeGreaterThan(53);
    data.rows[0].cells[0].text = Array.from({ length: 100 }, () => 'ROW-KEEP').join('\n');
    const recovered = await planBlankWriterFlow(meta,[source]);
    expect(recovered?.fragments.some(frame=>frame.table?.fitted)).toBe(true);
    expect(recovered?.fragments.flatMap(frame=>frame.table?Array.from({length:frame.table.end-frame.table.start},(_,i)=>frame.table!.start+i):[])).toEqual([0,1]);
    expect(source.tableData?.rows[0].cells[0].text.match(/ROW-KEEP/g)).toHaveLength(100);
  });

});
