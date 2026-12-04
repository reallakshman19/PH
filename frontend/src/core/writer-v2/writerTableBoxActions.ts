import { editRuns } from '../../../packages/table-pro/src/content.js';
import { executeWriterStructure, writerCellOwner, type WriterKernelStructureCommand } from './table-pro/writerTableKernelBridge';
import { normalizeWriterTableData } from './table-pro/writerTableStructureActions';
import type {
  WriterElementV2,
  WriterTableCell,
  WriterTableData,
  WriterTableRow,
} from './types';
import { useWriterV2Store } from './writerV2Store';
import {
  dispatchDurableWriterHelperLatest,
} from './durableWriterHelperDispatch';

export interface WriterTableActionResult {
  changed: boolean;
  message: string;
}

type TableMutation = (
  tableData: WriterTableData,
) => boolean;

export async function updateActiveTableCell(
  rowId: string,
  cellId: string,
  text: string,
): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      const rowIndex = tableData.rows.findIndex(row => row.id === rowId);
      const columnIndex = tableData.rows[rowIndex]?.cells.findIndex(cell => cell.id === cellId) ?? -1;
      const owner = writerCellOwner(tableData,rowIndex,columnIndex);
      if (!owner) return false;
      const cell = tableData.rows[owner.rowIndex].cells[owner.columnIndex];
      if (cell.text === text) return false;
      if (cell.runs) cell.runs = editRuns(cell.text,cell.runs,text);
      cell.text = text;
      return true;
    },
    'Updated Writer table cell.',
  );
}

export async function addActiveTableRow(): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      return applyStructure(tableData,{type:'insertRow',index:tableData.rows.length});
    },
    'Added Writer table row.',
  );
}

export async function removeActiveTableRow(): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      if (tableData.rows.length <= 1) {
        return false;
      }

      return applyStructure(tableData,{type:'deleteRow',index:tableData.rows.length-1});
    },
    'Removed Writer table row.',
  );
}

export async function addActiveTableColumn(): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      return applyStructure(tableData,{type:'insertColumn',index:tableData.columns.length});
    },
    'Added Writer table column.',
  );
}

export async function removeActiveTableColumn(): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      if (tableData.columns.length <= 1) {
        return false;
      }

      return applyStructure(tableData,{type:'deleteColumn',index:tableData.columns.length-1});
    },
    'Removed Writer table column.',
  );
}

export async function updateActiveTableColumnLabel(
  columnId: string,
  label: string,
): Promise<WriterTableActionResult> {
  const table = getActiveTableBox();

  if (!table?.tableData) {
    return noActiveTableResult();
  }

  return commitTableMutation(
    table.id,
    (tableData) => {
      const column = tableData.columns.find(
        (item) => item.id === columnId,
      );

      if (!column || column.label === label) {
        return false;
      }

      column.label = label;
      return true;
    },
    'Updated Writer table column label.',
  );
}

export function getActiveTableBox(): WriterElementV2 | null {
  const store = useWriterV2Store.getState();
  const activeId =
    store.activeId
    ?? store.selectedIds.at(-1);

  if (!activeId) return null;

  const element = store.elements.find(
    (item) => item.id === activeId,
  );

  if (
    !element
    || element.type !== 'tableBox'
    || element.locked
    || element.hidden
  ) {
    return null;
  }

  return element;
}

async function commitTableMutation(
  tableId: string,
  mutate: TableMutation,
  message: string,
): Promise<WriterTableActionResult> {
  const result =
    await dispatchDurableWriterHelperLatest(
      'Writer table-box update',
      (state) => {
        const table = state.elements.find(
          (item) => item.id === tableId,
        );

        if (
          !table
          || table.type !== 'tableBox'
          || table.locked
          || table.hidden
          || !table.tableData
        ) {
          return null;
        }

        const tableData =
          cloneTableData(table.tableData);

        if (!mutate(tableData)) {
          return null;
        }

        return {
          type: 'UPDATE_WRITER_ELEMENT',
          id: table.id,
          patch: {
            tableData,
            plainText:
              summarizeTable(tableData),
          },
        };
      },
    );

  return {
    changed: result.changed,
    message: result.changed
      ? message
      : result.reason,
  };
}

function noActiveTableResult(): WriterTableActionResult {
  return {
    changed: false,
    message:
      'No active Writer table selected.',
  };
}

function summarizeTable(
  tableData: WriterTableData,
): string {
  return `Table ${tableData.columns.length}x${tableData.rows.length}`;
}

function cloneTableData(
  tableData: WriterTableData,
): WriterTableData {
  return {
    ...tableData,
    columns: tableData.columns.map(
      (column) => ({ ...column }),
    ),
    rows: tableData.rows.map(
      (row): WriterTableRow => ({
        ...row,
        cells: row.cells.map(
          (cell): WriterTableCell => ({
            ...cell,
            ...(cell.style
              ? {
                  style: {
                    ...cell.style,
                    ...(cell.style.borders
                      ? {
                          borders: {
                            ...cell.style.borders,
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          }),
        ),
      }),
    ),
  };
}

function applyStructure(data: WriterTableData, command: WriterKernelStructureCommand): boolean {
  const normalized = normalizeWriterTableData(data);
  if (!normalized) return false;
  const result = executeWriterStructure(normalized,command);
  if (!result.changed) return false;
  Object.assign(data,result.data);
  return true;
}
