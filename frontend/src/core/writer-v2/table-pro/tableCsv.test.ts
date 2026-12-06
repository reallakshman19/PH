import { describe, expect, it } from 'vitest';
import { parseDelimited } from '../../../../packages/table-pro/src/formats.js';
import type { WriterTableData } from '../types';
import { formatTableCsv, suggestCsvUnitHeader, tableCsvFilename, tableRowsForCsv } from './tableCsv';

describe('shared table CSV', () => {
  it('preserves exact cell strings, record widths and control-safe spreadsheet text', () => {
    const row = ['001', '0.123456789012345', '-3.01e-05', '+.15', '⌀168.3', 'a,"b"\r\nc ', '', undefined, '@SUM(1)', ' =1+1', '\u000b=1+1', '\nplain'];
    const csv = formatTableCsv([row]);
    expect(csv).toBe('"001","0.123456789012345","-3.01e-05","+.15","⌀168.3","a,""b""\r\nc ","","[unresolved]","\'@SUM(1)","\' =1+1","\'\u000b=1+1","\'\nplain"\r\n');
    expect(parseDelimited(csv)[0]).toEqual([...row.slice(0, 7), '[unresolved]', "'@SUM(1)", "' =1+1", "'\u000b=1+1", "'\nplain"]);
  });

  it('uses only real Writer headers and emits horizontal/vertical merged text once', () => {
    const data: WriterTableData = {
      hasHeaderRow: true,
      columns: [{ id: 'c1', label: 'Line' }, { id: 'c2', label: 'Qty' }, { id: 'c3', label: 'Note' }],
      rows: [
        { id: 'r1', cells: [
          { id: 'master', text: 'Merged', rowSpan: 2, colSpan: 2 },
          { id: 'covered1', text: '', mergedInto: { rowIndex: 0, columnIndex: 0 } },
          { id: 'unread', text: '' },
        ] },
        { id: 'r2', cells: [
          { id: 'covered2', text: '', mergedInto: { rowIndex: 0, columnIndex: 0 } },
          { id: 'covered3', text: '', mergedInto: { rowIndex: 0, columnIndex: 0 } },
          { id: 'blank', text: '' },
        ] },
      ],
    };
    const rows = tableRowsForCsv(data, new Set(['unread']));
    expect(formatTableCsv(rows)).toBe('"Line","Qty","Note"\r\n"Merged","","[unresolved]"\r\n"","",""\r\n');
    expect(tableRowsForCsv({ ...data, hasHeaderRow: false })).toEqual([['Merged', '', ''], ['', '', '']]);
    expect(data.rows[0].cells[0].text).toBe('Merged');
  });

  it('suggests only a recognizable unit row and leaves source rows unchanged', () => {
    const source = [['Run length', 'Design pressure'], ['mm', 'MPa'], ['1800', '0.55']];
    expect(suggestCsvUnitHeader(source)).toEqual(['Run length (mm)', 'Design pressure (MPa)']);
    expect(source[1]).toEqual(['mm', 'MPa']);
    expect(suggestCsvUnitHeader([['Grouped heading', ''], ...source.slice(1)])).toBeUndefined();
    expect(suggestCsvUnitHeader([source[0], ['123', '0.25'], source[2]])).toBeUndefined();
    expect(suggestCsvUnitHeader([source[0], ['mm', undefined], source[2]])).toBeUndefined();
    expect(tableCsvFilename('..Line/A:B ')).toBe('Line-A-B.csv');
  });
});
