import { joinWriterRuns } from './writerTableRichText';
import type { TextRun } from '../../../../packages/table-pro/src/content.js';
import type { WriterTableCell, WriterTableData, WriterTableColumn, WriterTableRow } from '../types';
import { execute, occupancy, type Table, type Cell, type Rect, type Command } from '../../../../packages/table-pro/src/core.js';

type Address = { rowIndex: number; columnIndex: number };
export type WriterKernelStructureCommand =
  | { type: 'insertRow' | 'deleteRow' | 'insertColumn' | 'deleteColumn'; index: number }
  | { type: 'merge'; range: Rect }
  | ({ type: 'split' } & Address);

const rowKey = (r: number) => 'legacy-row:' + r;
const columnKey = (c: number) => 'legacy-column:' + c;
const cellKey = (r: number, c: number) => 'legacy-cell:' + r + ':' + c;
const span = (n: number | undefined, available: number) =>
  Math.max(1, Math.min(available, Number.isFinite(n) ? Math.trunc(n!) : 1));
const addressMatches = (a: Address | undefined, r: number, c: number) =>
  a?.rowIndex === r && a?.columnIndex === c;

/** Resolve a valid covered position to its physical master. Stale or malformed
 * references are not allowed to redirect an edit into an unrelated cell. */
export function writerCellOwner(data: WriterTableData, r: number, c: number): Address | undefined {
  const cell = data.rows[r]?.cells[c];
  if (!cell) return undefined;
  const ref = cell.mergedInto;
  if (ref && Number.isInteger(ref.rowIndex) && Number.isInteger(ref.columnIndex)) {
    const master = data.rows[ref.rowIndex]?.cells[ref.columnIndex];
    if (master && !master.mergedInto && (ref.rowIndex !== r || ref.columnIndex !== c)
      && r >= ref.rowIndex && r < ref.rowIndex + span(master.rowSpan, data.rows.length - ref.rowIndex)
      && c >= ref.columnIndex && c < ref.columnIndex + span(master.colSpan, data.columns.length - ref.columnIndex)) {
      return ref;
    }
  }
  return { rowIndex: r, columnIndex: c };
}

/** Use the canonical core for topology, but keep original Writer style/label
 * metadata at the host boundary. Synthetic headers do not enter body indexes.
 * Unambiguous merges are rebuilt; conflicting spans are dissolved, preserving
 * the contents of independent cells rather than silently hiding them. */
function importBody(data: WriterTableData) {
  const rows = data.rows.map((_, r) => ({ id: rowKey(r) }));
  const columns = data.columns.map((_, c) => ({ id: columnKey(c) }));
  const cells: Record<string, Cell> = Object.create(null);
  const masters = new Map<string, WriterTableCell>();
  const owned = rows.map(() => columns.map(() => false));
  let repaired = false;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < columns.length; c++) {
      if (owned[r][c]) continue;
      const original = data.rows[r].cells[c];
      let rs = original.mergedInto ? 1 : span(original.rowSpan, rows.length - r);
      let cs = original.mergedInto ? 1 : span(original.colSpan, columns.length - c);
      let conflict = false;
      for (let y = r; y < r + rs; y++) {
        for (let x = c; x < c + cs; x++) {
          if (y === r && x === c) continue;
          const other = data.rows[y].cells[x];
          if (owned[y][x] || (other.mergedInto
              ? !addressMatches(other.mergedInto, r, c)
              : Boolean(other.text) || (other.rowSpan ?? 1) > 1 || (other.colSpan ?? 1) > 1)) {
            conflict = true;
          }
        }
      }
      if (conflict) { rs = 1; cs = 1; repaired = true; }
      if (original.mergedInto || rs !== (original.rowSpan ?? 1) || cs !== (original.colSpan ?? 1)) repaired = true;
      const id = cellKey(r, c);
      const content: string[] = [];
      const fragments: {text:string; runs?:TextRun[]; style:WriterTableCell['style'] & object}[] = [];
      for (let y = r; y < r + rs; y++) {
        for (let x = c; x < c + cs; x++) {
          owned[y][x] = true;
          const source = data.rows[y].cells[x];
          const text = source.text;
          if (text) {
            content.push(text);
            fragments.push({ text, runs: source.runs, style: { ...data.defaultCellStyle, ...data.columns[x].style, ...source.style } });
          }
          if ((y !== r || x !== c) && text) repaired = true;
        }
      }
      cells[id] = { id, rowId: rows[r].id, columnId: columns[c].id, rowSpan: rs, colSpan: cs, text: content.join('\n'), runs: fragments.some(f => f.runs?.length) || fragments.length > 1 ? joinWriterRuns(fragments) : original.runs };
      masters.set(id, original);
    }
  }
  const table: Table = { schemaVersion: 1, id: 'writer-body', revision: 0, nextId: 1, rows, columns, cells, recovered: [] };
  occupancy(table);
  return { table, masters, repaired };
}

function uniqueIds(source: readonly string[], prefix: string) {
  const reserved = new Set(source);
  const assigned = new Set<string>();
  return (preferred?: string): string => {
    if (preferred && !assigned.has(preferred)) {
      assigned.add(preferred);
      return preferred;
    }
    let id: string;
    do {
      // A new ID must not alias a deleted row/column/cell referenced by an
      // older gesture or an undo snapshot. Do not recycle local counters.
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      id = prefix + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    } while (reserved.has(id) || assigned.has(id));
    assigned.add(id);
    return id;
  };
}

/** Projection is deliberately topology-only. Do not flatten inherited styles or
 * roundtrip widths through CSS px; preserve original row/column/cell metadata.
 * A moved merged master keeps its original cell ID and formatting. */
function exportBody(data: WriterTableData, table: Table, masters: Map<string, WriterTableCell>): WriterTableData {
  const sourceRows = new Map(data.rows.map((r, i) => [rowKey(i), { row: r, index: i }]));
  const sourceColumns = new Map(data.columns.map((c, i) => [columnKey(i), { column: c, index: i }]));
  const rowId = uniqueIds(data.rows.map(r => r.id), 'table-pro-row-');
  const columnId = uniqueIds(data.columns.map(c => c.id), 'table-pro-column-');
  const cellId = uniqueIds(data.rows.flatMap(r => r.cells.map(c => c.id)), 'table-pro-cell-');
  const { grid, bounds } = occupancy(table);
  const widths = data.columns.map(c => c.width).filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0);
  const newColumnWidth = widths.length ? widths.reduce((a, b) => a + b / widths.length, 0) : 120;
  const columns: WriterTableColumn[] = table.columns.map(c => {
    const original = sourceColumns.get(c.id)?.column;
    return original ? { ...original, id: columnId(original.id) } : { id: columnId(), label: 'New Column', width: newColumnWidth };
  });
  const rows: WriterTableRow[] = table.rows.map((row, r) => {
    const originalRow = sourceRows.get(row.id);
    return {
      ...originalRow?.row, id: rowId(originalRow?.row.id),
      cells: table.columns.map((column, c) => {
        const originalColumn = sourceColumns.get(column.id);
        const slot = originalRow && originalColumn ? data.rows[originalRow.index].cells[originalColumn.index] : undefined;
        const id = grid[r][c]!;
        const b = bounds.get(id)!;
        if (b.r0 === r && b.c0 === c) {
          const originalMaster = masters.get(id) ?? slot;
          const cell = table.cells[id];
          return {
            ...originalMaster,
            id: cellId(originalMaster?.id),
            text: cell.text,
            runs: cell.runs,
            rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
            colSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
            mergedInto: undefined,
          };
        }
        return {
          ...slot,
          id: cellId(slot?.id),
          text: '',
          runs: undefined,
          rowSpan: undefined,
          colSpan: undefined,
          mergedInto: { rowIndex: b.r0, columnIndex: b.c0 },
        };
      }),
    };
  });
  return { ...data, columns, rows };
}

export function executeWriterStructure(data: WriterTableData, command: WriterKernelStructureCommand):
  { data: WriterTableData; changed: boolean; repaired: boolean; message?: string } {
  try {
    const { table, masters, repaired } = importBody(data);
    let coreCommand: Command;
    if (command.type === 'split') {
      const id = occupancy(table).grid[command.rowIndex]?.[command.columnIndex];
      if (!id) return { data, changed: false, repaired: false, message: 'Selected table cell was not found.' };
      const master = table.cells[id];
      if (master.rowSpan === 1 && master.colSpan === 1) {
        return { data, changed: false, repaired: false, message: 'Selected table cell is not merged.' };
      }
      coreCommand = { type: 'split', id };
    } else {
      coreCommand = command;
    }
    // Expand inherited styles to explicit runs only when merging. Other operations
    // retain original inheritance and authored runs.
    if (coreCommand.type === 'merge') {
      for (const cell of Object.values(table.cells)) {
        const r = table.rows.findIndex(row => row.id === cell.rowId);
        const c = table.columns.findIndex(col => col.id === cell.columnId);
        const source = masters.get(cell.id);
        if (cell.text && source) cell.runs = joinWriterRuns([{ text: cell.text, runs: cell.runs,
          style: { ...data.defaultCellStyle, ...data.columns[c].style, ...data.rows[r].cells[c].style } }]);
      }
    }
    const next = execute(table, coreCommand);
    if (coreCommand.type === 'merge') {
      for (const cell of Object.values(next.cells)) {
        const original = table.cells[cell.id];
        if (original && original.rowSpan === cell.rowSpan && original.colSpan === cell.colSpan && original.text === cell.text) {
          cell.runs = masters.get(cell.id)?.runs;
        }
      }
    }
    return { data: exportBody(data, next, masters), changed: true, repaired };
  } catch (error) {
    // A genuine algorithm/resource error must leave all existing content intact.
    return { data, changed: false, repaired: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Recover topology for layout without creating a document edit. The caller
 * retains the authored snapshot; no repaired projection replaces it on save. */
export function reconcileWriterStructure(data: WriterTableData): WriterTableData {
  const { table, masters } = importBody(data);
  return exportBody(data, table, masters);
}
