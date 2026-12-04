import { executeWriterStructure, reconcileWriterStructure, type WriterKernelStructureCommand } from './writerTableKernelBridge';
import type {
  WriterElementV2,
  WriterTableCell,
  WriterTableColumn,
  WriterTableData,
  WriterTableRow,
} from '../types';
import type { WriterTableSelection } from './writerTableSelection';
import {
  isTableElement,
  normalizeTableSelection,
} from './writerTableSelection';

export interface WriterTableStructureActionResult {
  elements: WriterElementV2[];
  changed: boolean;
  message: string;
}

export function normalizeWriterTableElement(
  elements: WriterElementV2[],
  tableElementId: string,
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    if (!element.tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    const normalized = normalizeWriterTableData(element.tableData);

    return {
      element: {
        ...element,
        tableData: normalized,
        updatedAt: nowIso(),
      },
      changed: JSON.stringify(normalized) !== JSON.stringify(element.tableData),
      message: 'Table data normalized.',
    };
  });
}

export function insertWriterTableRow(
  elements: WriterElementV2[],
  tableElementId: string,
  rowIndex: number,
  position: 'above' | 'below',
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    const insertIndex = clamp(
      position === 'above' ? rowIndex : rowIndex + 1,
      0,
      tableData.rows.length,
    );

    return applyKernelStructure(element, tableData, { type: 'insertRow', index: insertIndex },
      position === 'above' ? 'Inserted table row above.' : 'Inserted table row below.');
  });
}

export function deleteWriterTableRow(
  elements: WriterElementV2[],
  tableElementId: string,
  rowIndex: number,
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    if (tableData.rows.length <= 1) {
      return {
        element,
        changed: false,
        message: 'Cannot delete the last table row.',
      };
    }

    if (!tableData.rows[rowIndex]) {
      return {
        element,
        changed: false,
        message: 'Selected table row was not found.',
      };
    }

    return applyKernelStructure(element, tableData, { type: 'deleteRow', index: rowIndex }, 'Deleted table row.');
  });
}

export function insertWriterTableColumn(
  elements: WriterElementV2[],
  tableElementId: string,
  columnIndex: number,
  position: 'left' | 'right',
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    const insertIndex = clamp(
      position === 'left' ? columnIndex : columnIndex + 1,
      0,
      tableData.columns.length,
    );

    return applyKernelStructure(element, tableData, { type: 'insertColumn', index: insertIndex },
      position === 'left' ? 'Inserted table column left.' : 'Inserted table column right.');
  });
}

export function deleteWriterTableColumn(
  elements: WriterElementV2[],
  tableElementId: string,
  columnIndex: number,
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    if (tableData.columns.length <= 1) {
      return {
        element,
        changed: false,
        message: 'Cannot delete the last table column.',
      };
    }

    if (!tableData.columns[columnIndex]) {
      return {
        element,
        changed: false,
        message: 'Selected table column was not found.',
      };
    }

    return applyKernelStructure(element, tableData, { type: 'deleteColumn', index: columnIndex }, 'Deleted table column.');
  });
}

export function mergeWriterTableCells(
  elements: WriterElementV2[],
  selection: WriterTableSelection,
): WriterTableStructureActionResult {
  const normalized = normalizeTableSelection(selection);

  if (normalized.cells.length < 2) {
    return unchanged(elements, 'Select at least two cells to merge.');
  }

  return updateTableElement(elements, normalized.elementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    const range = selectionToRange(normalized);

    if (!range) {
      return {
        element,
        changed: false,
        message: 'Invalid table cell selection.',
      };
    }

    if (!rangeExists(tableData, range)) {
      return {
        element,
        changed: false,
        message: 'Selected merge range is outside the table.',
      };
    }

    return applyKernelStructure(element, tableData, {
      type: 'merge',
      range: { r0: range.rowStart, r1: range.rowEnd, c0: range.columnStart, c1: range.columnEnd },
    }, 'Merged table cells.');
  });
}

export function splitWriterTableCell(
  elements: WriterElementV2[],
  tableElementId: string,
  rowIndex: number,
  columnIndex: number,
): WriterTableStructureActionResult {
  return updateTableElement(elements, tableElementId, (element) => {
    const tableData = normalizeWriterTableData(element.tableData);

    if (!tableData) {
      return {
        element,
        changed: false,
        message: 'Selected table has no table data.',
      };
    }

    return applyKernelStructure(element, tableData, { type: 'split', rowIndex, columnIndex }, 'Split merged table cell.');
  });
}

function applyKernelStructure(element: WriterElementV2, data: WriterTableData,
  command: WriterKernelStructureCommand, message: string) {
  const result = executeWriterStructure(data, command);
  if (!result.changed) return { element, changed: false, message: result.message ?? 'Table is unchanged.' };
  return {
    element: { ...element, tableData: result.data, updatedAt: nowIso() },
    changed: true,
    message: result.repaired ? message + ' Recovered inconsistent merged cells.' : message,
  };
}

export function normalizeWriterTableData(
  tableData: WriterTableData | undefined,
): WriterTableData | undefined {
  if (!tableData || !Array.isArray(tableData.columns) || tableData.columns.length === 0) {
    return undefined;
  }

  const columns = tableData.columns.map((column, index) => ({
    id: column.id || `col-${index + 1}`,
    label: column.label,
    width: column.width,
    style: column.style,
  }));

  const rows = Array.isArray(tableData.rows) && tableData.rows.length > 0
    ? tableData.rows
    : [createEmptyRow(columns, 'row-1')];

  // Some older importers returned more cells than declared columns.
  // Extend the grid instead of dropping the surplus cell text.
  const columnCount = rows.reduce((n, row) => Math.max(n, row.cells?.length ?? 0), columns.length);
  const usedColumnIds = new Set(columns.map(column => column.id));
  while (columns.length < columnCount) {
    let id = 'recovered-col-' + (columns.length + 1);
    while (usedColumnIds.has(id)) id += '-';
    usedColumnIds.add(id);
    columns.push({ id, label: '', width: undefined, style: undefined });
  }

  const normalizedRows = rows.map((row, rowIndex) => {
    const cells: WriterTableCell[] = [];

    for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      const existing = row.cells?.[columnIndex];

      cells.push(
        existing
          ? {
              ...existing,
              id: existing.id || `cell-${rowIndex + 1}-${columnIndex + 1}`,
              text: existing.text ?? '',
            }
          : createEmptyCell(`cell-${rowIndex + 1}-${columnIndex + 1}`),
      );
    }

    return {
      ...row,
      id: row.id || `row-${rowIndex + 1}`,
      cells,
    };
  });

  return clearInvalidMergeReferences({
    ...tableData,
    columns,
    rows: normalizedRows,
  });
}

function clearInvalidMergeReferences(tableData: WriterTableData): WriterTableData {
  const rowCount = tableData.rows.length;
  const columnCount = tableData.columns.length;

  const rows = tableData.rows.map((row, rowIndex) => ({
    ...row,
    cells: row.cells.map((cell, columnIndex) => {
      const mergedInto = cell.mergedInto;

      if (!mergedInto) {
        return {
          ...cell,
          colSpan: normalizeSpan(cell.colSpan),
          rowSpan: normalizeSpan(cell.rowSpan),
        };
      }

      const valid = mergedInto.rowIndex >= 0
        && mergedInto.rowIndex < rowCount
        && mergedInto.columnIndex >= 0
        && mergedInto.columnIndex < columnCount
        && !(mergedInto.rowIndex === rowIndex && mergedInto.columnIndex === columnIndex);

      return valid
        ? {
            ...cell,
            colSpan: undefined,
            rowSpan: undefined,
          }
        : {
            ...cell,
            mergedInto: undefined,
            colSpan: undefined,
            rowSpan: undefined,
          };
    }),
  }));

  return {
    ...tableData,
    rows,
  };
}

function updateTableElement(
  elements: WriterElementV2[],
  tableElementId: string,
  updater: (
    element: WriterElementV2 & { type: 'tableBox' },
  ) => {
    element: WriterElementV2;
    changed: boolean;
    message: string;
  },
): WriterTableStructureActionResult {
  let found = false;
  let changed = false;
  let message = 'Table was not found.';

  const nextElements = elements.map((element) => {
    if (element.id !== tableElementId) return element;

    found = true;

    if (!isTableElement(element)) {
      message = 'Selected Writer element is not a table.';
      return element;
    }

    const result = updater(element);
    changed = result.changed;
    message = result.message;

    return result.element;
  });

  if (!found) {
    return unchanged(elements, message);
  }

  return {
    elements: changed ? nextElements : elements,
    changed,
    message,
  };
}

function createEmptyRow(
  columns: WriterTableColumn[],
  id: string,
): WriterTableRow {
  return {
    id,
    cells: columns.map((_, index) =>
      createEmptyCell(`${id}-cell-${index + 1}`),
    ),
  };
}

function createEmptyCell(id: string): WriterTableCell {
  return {
    id,
    text: '',
  };
}

function selectionToRange(selection: WriterTableSelection): {
  rowStart: number;
  rowEnd: number;
  columnStart: number;
  columnEnd: number;
} | null {
  if (selection.cells.length === 0) return null;

  return {
    rowStart: Math.min(...selection.cells.map((cell) => cell.rowIndex)),
    rowEnd: Math.max(...selection.cells.map((cell) => cell.rowIndex)),
    columnStart: Math.min(...selection.cells.map((cell) => cell.columnIndex)),
    columnEnd: Math.max(...selection.cells.map((cell) => cell.columnIndex)),
  };
}

function rangeExists(
  tableData: WriterTableData,
  range: {
    rowStart: number;
    rowEnd: number;
    columnStart: number;
    columnEnd: number;
  },
): boolean {
  return range.rowStart >= 0
    && range.columnStart >= 0
    && range.rowEnd < tableData.rows.length
    && range.columnEnd < tableData.columns.length;
}

function normalizeSpan(value: number | undefined): number | undefined {
  if (!value || value <= 1) return undefined;
  return Math.max(2, Math.trunc(value));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function unchanged(
  elements: WriterElementV2[],
  message: string,
): WriterTableStructureActionResult {
  return {
    elements,
    changed: false,
    message,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

export function recoverWriterTableDataForLayout(data: WriterTableData): WriterTableData {
  const normalized = normalizeWriterTableData(data);
  if (!normalized) return data;
  return reconcileWriterStructure(normalized);
}
