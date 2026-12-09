import type { WriterTableData } from '../types';
import { scriptAwareText } from '../../../../packages/table-pro/src/scriptText.js';
import { writerCellOwner } from './writerTableKernelBridge';

export const UNRESOLVED_CSV_CELL = '[unresolved]';

function spreadsheetText(value: string): string {
  const signedNumber = /^[+-](?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  // PDF and imported cells are untrusted. A quoted CSV field can still run in a spreadsheet.
  // eslint-disable-next-line no-control-regex -- Spreadsheet parsers can ignore leading controls.
  const formula = /^[\s\u0000-\u001f\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/u.test(value);
  return formula && !signedNumber.test(value) ? "'" + value : value;
}

export function formatTableCsv(rows: readonly (readonly (string | undefined)[])[]): string {
  return rows.map(row => row.map(cell => {
    const value = cell === undefined ? UNRESOLVED_CSV_CELL : spreadsheetText(cell);
    return '"' + value.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
}

export function tableRowsForCsv(data: WriterTableData, unresolvedIds?: ReadonlySet<string>) {
  const header = data.hasHeaderRow !== false
    ? [data.columns.map(column => column.label ?? column.id)]
    : [];
  return [
    ...header,
    ...data.rows.map((row, r) => data.columns.map((_, c): string | undefined => {
      const cell = row.cells[c];
      if (!cell) return '';
      const owner = writerCellOwner(data, r, c);
      if (owner && (owner.rowIndex !== r || owner.columnIndex !== c)) return '';
      return unresolvedIds?.has(cell.id) ? undefined : scriptAwareText(cell.text,cell.runs);
    })),
  ];
}

export function tableCsvFilename(name: string): string {
  // eslint-disable-next-line no-control-regex -- File names cannot contain controls.
  const stem = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
  return (stem || 'table') + '.csv';
}

const UNIT = /^(?:(?:mm|cm|m|km|in|ft|lb|lbf|psi|psig|bar|barg|(?:[kM]?)Pa|kPag|MPag|(?:[kM]?)N|(?:[kM]?)W|g|kg|t|L|min|s|h|rpm|Hz|°[CF]|K|%)(?:[²³]|\^[23])?)(?:[·*/](?:m|s|h|min|kg|ft|in)(?:[²³]|\^[23])?)?$/u;

/** Conservative preview only: fold a separate, fully recognized unit row
 * into clear column labels. Merged/blank labels and numeric data are not guessed. */
export function suggestCsvUnitHeader(rows: readonly (readonly (string | undefined)[])[]) {
  const [labels, units, firstDataRow] = rows;
  if (!firstDataRow || !labels || !units || labels.length < 2 || labels.length !== units.length
    || !labels.every(label => !!label && /\p{L}/u.test(label) && !/[\r\n()[\]]/.test(label) && !UNIT.test(label.trim()))
    || !units.every(unit => !!unit && UNIT.test(unit.trim()))
    || !firstDataRow.some(value => typeof value === 'string' && /^[+-]?\d/.test(value.trim()))) return;
  return labels.map((label, index) => label + ' (' + units[index]!.trim() + ')');
}
