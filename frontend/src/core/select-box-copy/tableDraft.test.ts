import { describe, expect, it } from 'vitest';
import {
  addTableDraftColumn,
  addTableDraftRow,
  createTableDraftFromResult,
  removeTableDraftColumn,
  removeTableDraftRow,
  tableDraftToResult,
  updateTableDraftCell,
} from './tableDraft';

const sourceTable = {
  confidence: 0.82,
  html: '<table></table>',
  tsv: 'A\tB',
  tableData: {
    columns: [{ id: 'col-1' }, { id: 'col-2' }],
    rows: [
      {
        id: 'row-1',
        cells: [
          { id: 'cell-1-1', text: 'A' },
          { id: 'cell-1-2', text: 'B' },
        ],
      },
    ],
  },
};

describe('select-box-copy table draft', () => {
  it('keeps IDs unique when a middle row or column is removed and added again', () => {
    let draft = addTableDraftRow(addTableDraftRow(createTableDraftFromResult(sourceTable)));
    draft = addTableDraftRow(removeTableDraftRow(draft, 1));
    draft = addTableDraftColumn(addTableDraftColumn(draft));
    draft = addTableDraftColumn(removeTableDraftColumn(draft, 1));
    const ids = [...draft.tableData.columns.map(c => c.id), ...draft.tableData.rows.flatMap(r => [r.id, ...r.cells.map(c => c.id)])];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('edits a cell and regenerates TSV/HTML', () => {
    const draft = updateTableDraftCell(
      createTableDraftFromResult(sourceTable),
      0,
      1,
      'Changed',
    );

    const result = tableDraftToResult(draft);

    expect(result.tsv).toBe('A\tChanged');
    expect(result.html).toContain('Changed');
  });

  it('preserves explicit authored headers without exposing internal IDs', () => {
    const table={...sourceTable,tableData:{...sourceTable.tableData,hasHeaderRow:true,
      columns:[{id:'col-1',label:'Actual header'},{id:'col-2'}]}};
    const result=tableDraftToResult(createTableDraftFromResult(table));
    expect(result.tsv).toBe('Actual header\t\nA\tB');
    expect(result.html).toContain('<th>Actual header</th><th></th>');
    expect(result.html).not.toContain('col-2');
  });

  it('keeps explicit no-header and source warning through a corrected draft', () => {
    const table={...sourceTable,sourceId:'native-grid',sourceWarning:'Compare source',
      tableData:{...sourceTable.tableData,hasHeaderRow:false}};
    const result=tableDraftToResult(updateTableDraftCell(createTableDraftFromResult(table),0,1,'-2.50'));
    expect(result.tsv).toBe('A\t-2.50');
    expect(result.html).not.toContain('<thead>');
    expect(result.sourceId).toBe('native-grid');
    expect(result.sourceWarning).toBe('Compare source');
  });

  it('adds and removes rows', () => {
    let draft = createTableDraftFromResult(sourceTable);

    draft = addTableDraftRow(draft);
    expect(draft.tableData.rows).toHaveLength(2);

    draft = removeTableDraftRow(draft, 1);
    expect(draft.tableData.rows).toHaveLength(1);
  });

  it('adds and removes columns', () => {
    let draft = createTableDraftFromResult(sourceTable);

    draft = addTableDraftColumn(draft);
    expect(draft.tableData.columns).toHaveLength(3);
    expect(draft.tableData.rows[0].cells).toHaveLength(3);

    draft = removeTableDraftColumn(draft, 2);
    expect(draft.tableData.columns).toHaveLength(2);
    expect(draft.tableData.rows[0].cells).toHaveLength(2);
  });
});