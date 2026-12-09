import { executeWriterStructure, writerCellOwner, type WriterKernelStructureCommand } from '../writer-v2/table-pro/writerTableKernelBridge';
import { editRuns } from '../../../packages/table-pro/src/content.js';
import type { WriterTableData } from '@/core/writer-v2/types';
import type { SelectBoxTableResult } from './types';
import {
  tableDataToHtml,
  tableDataToTsv,
  normalizeSelectBoxTableData,
} from './tableReconstruction';

export interface SelectBoxTableDraft {
  confidence: number;
  sourceId?: string;
  sourceWarning?: string;
  tableData: WriterTableData;
}

export function createTableDraftFromResult(
  table: SelectBoxTableResult,
): SelectBoxTableDraft {
  return {
    confidence: table.confidence,
    sourceId: table.sourceId,
    sourceWarning: table.sourceWarning,
    tableData: cloneTableData(normalizeSelectBoxTableData(table.tableData)),
  };
}

export function updateTableDraftCell(
  draft: SelectBoxTableDraft,
  rowIndex: number,
  cellIndex: number,
  text: string,
): SelectBoxTableDraft {
  const tableData = cloneTableData(draft.tableData);

  const owner=writerCellOwner(tableData,rowIndex,cellIndex);
  const row=owner?tableData.rows[owner.rowIndex]:undefined;
  const cell=owner?row?.cells[owner.columnIndex]:undefined;

  if (!row || !cell || !owner) return draft;

  row.cells[owner.columnIndex] = {
    ...cell,
    text,
    runs:cell.runs?editRuns(cell.text,cell.runs,text):undefined,
  };

  return {
    ...draft,
    tableData,
  };
}

function structure(draft:SelectBoxTableDraft,command:WriterKernelStructureCommand):SelectBoxTableDraft {
  const result=executeWriterStructure(draft.tableData,command);
  return result.changed?{...draft,tableData:result.data}:draft;
}
export function addTableDraftRow(draft:SelectBoxTableDraft):SelectBoxTableDraft {
  return structure(draft,{type:'insertRow',index:draft.tableData.rows.length});
}
export function removeTableDraftRow(draft:SelectBoxTableDraft,rowIndex:number):SelectBoxTableDraft {
  return draft.tableData.rows.length<=1?draft:structure(draft,{type:'deleteRow',index:rowIndex});
}
export function addTableDraftColumn(draft:SelectBoxTableDraft):SelectBoxTableDraft {
  return structure(draft,{type:'insertColumn',index:draft.tableData.columns.length});
}
export function removeTableDraftColumn(draft:SelectBoxTableDraft,columnIndex:number):SelectBoxTableDraft {
  return draft.tableData.columns.length<=1?draft:structure(draft,{type:'deleteColumn',index:columnIndex});
}

export function tableDraftToResult(
  draft: SelectBoxTableDraft,
): SelectBoxTableResult {
  return {
    confidence: draft.confidence,
    ...(draft.sourceId!==undefined?{sourceId:draft.sourceId}:{}),
    ...(draft.sourceWarning!==undefined?{sourceWarning:draft.sourceWarning}:{}),
    tableData: cloneTableData(draft.tableData),
    html: tableDataToHtml(draft.tableData),
    tsv: tableDataToTsv(draft.tableData),
  };
}

function cloneTableData(tableData: WriterTableData): WriterTableData {
  return {
    ...tableData,
    columns: tableData.columns.map((column) => ({ ...column })),
    rows: tableData.rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => ({ ...cell })),
    })),
  };
}