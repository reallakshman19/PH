import { editRuns, runsFor } from '../../../packages/table-pro/src/content.js';
import { importOcrTable } from './ocrTableImport';
import { recoverWriterTableDataForLayout } from '../writer-v2/table-pro/writerTableStructureActions';
import type { PdfRect } from '../writer-v2/types';
import type {
  WriterTableCell,
  WriterTableCellStyle,
  WriterTableData,
  WriterTableRow,
} from '../writer-v2/types';
import type {
  OcrTableBlock, OcrAffineTransform,
} from './types';

export interface OcrTableReviewColumn {
  id: string;
  label: string;
  width: number;
  sourceCellId?: string;
  originalLabel?:string;
  style?: WriterTableCellStyle;
}

export interface OcrTableReviewCell {
  id: string;
  sourceCellId?: string;
  rowIndex: number;
  columnIndex: number;
  originalText: string;
  originalRuns?: WriterTableCell['runs'];
  style?: WriterTableCellStyle;
  runs?: WriterTableCell['runs'];
  text: string;
  confidence: number;
  bbox?: PdfRect;
  rowSpan?: number;
  colSpan?: number;
  edited: boolean;
  mergedInto?: {rowIndex:number;columnIndex:number};
}

export interface OcrTableReviewRow {
  id: string;
  sourceRowId?: string;
  height?: number;
  rowIndex: number;
  cells: OcrTableReviewCell[];
}

export interface OcrTableReviewModel {
  id: string;
  pageIndex: number;
  bbox: PdfRect;
  confidence: number;
  hasHeaderRow: boolean;
  /** True when the first source row was projected to legacy labels. */
  sourceHeaderInLabels?: boolean;
  columns: OcrTableReviewColumn[];
  rows: OcrTableReviewRow[];
  sourceBlockId: string;
  sourcePageId?:OcrTableBlock['pageId'];
  sourceText: string;
  defaultCellStyle?: WriterTableCellStyle;
  headerCellStyle?: WriterTableCellStyle;
}

export interface CreateOcrTableReviewModelOptions {
  useFirstRowAsHeader?: boolean;
  fallbackColumnWidth?: number;
  viewportTransform?: OcrAffineTransform;
}

export function createOcrTableReviewModel(
  tableBlock: OcrTableBlock,
  options: CreateOcrTableReviewModelOptions = {},
): OcrTableReviewModel {
  const {data,sources,headerSources}=importOcrTable(tableBlock,{
    useFirstRowAsHeader:options.useFirstRowAsHeader??true,fallbackColumnWidth:options.fallbackColumnWidth,viewportTransform:options.viewportTransform,
  });
  return {
    id:`ocr-table-review-${tableBlock.id}`,pageIndex:tableBlock.pageIndex??0,
    bbox:tableBlock.bbox??tableBlock.rect,confidence:tableBlock.confidence??0,
    hasHeaderRow:data.hasHeaderRow===true,sourceHeaderInLabels:data.hasHeaderRow===true,
    defaultCellStyle: data.defaultCellStyle ? structuredClone(data.defaultCellStyle) : undefined,
    headerCellStyle: data.headerCellStyle ? structuredClone(data.headerCellStyle) : undefined,
    columns:data.columns.map(c=>({id:c.id,label:c.label??'',width:c.width??120,
      style:c.style ? structuredClone(c.style) : undefined,
      sourceCellId:headerSources.get(c.id)?.id,originalLabel:c.label??''})),
    rows:data.rows.map((row,r)=>({id:row.id,sourceRowId:row.id,height:row.height,rowIndex:r,cells:row.cells.map((cell,c)=>{
      const source=sources.get(cell.id);
      return {id:cell.id,sourceCellId:source?.id,rowIndex:r,columnIndex:c,originalText:cell.text,text:cell.text,
        style:cell.style ? structuredClone(cell.style) : undefined,
        originalRuns:cell.runs ? runsFor(cell.text,cell.runs) : undefined,
        runs:cell.runs ? runsFor(cell.text,cell.runs) : undefined,
        confidence:source?.confidence??1,bbox:source?.bbox,rowSpan:cell.rowSpan,colSpan:cell.colSpan,mergedInto:cell.mergedInto,edited:false};
    })})),
    sourceBlockId:tableBlock.id,sourcePageId:tableBlock.pageId,sourceText:tableBlock.text??'',
  };
}

export function updateOcrTableReviewCellText(
  model: OcrTableReviewModel,
  input: {
    rowIndex: number;
    columnIndex: number;
    text: string;
  },
): OcrTableReviewModel {
  const owner=model.rows[input.rowIndex]?.cells[input.columnIndex]?.mergedInto;
  const target=owner?{...input,...owner}:input;
  return {
    ...model,
    rows: model.rows.map((row) => {
      if (row.rowIndex !== target.rowIndex) {
        return row;
      }

      return {
        ...row,
        cells: row.cells.map((cell) => {
          if (cell.columnIndex !== target.columnIndex) {
            return cell;
          }

          return {
            ...cell,
            text: input.text,
            runs: input.text === cell.originalText
              ? cell.originalRuns
              : cell.runs ? editRuns(cell.text, cell.runs, input.text) : undefined,
            edited: input.text !== cell.originalText,
          };
        }),
      };
    }),
  };
}

export function renameOcrTableReviewColumn(
  model: OcrTableReviewModel,
  input: {
    columnIndex: number;
    label: string;
  },
): OcrTableReviewModel {
  return {
    ...model,
    columns: model.columns.map((column, columnIndex) =>
      columnIndex === input.columnIndex
        ? {
            ...column,
            label: input.label,
          }
        : column,
    ),
  };
}

export function setOcrTableReviewHeaderMode(
  model: OcrTableReviewModel,
  hasHeaderRow: boolean,
): OcrTableReviewModel {
  return {
    ...model,
    hasHeaderRow,
  };
}

export function getLowConfidenceOcrTableCells(
  model: OcrTableReviewModel,
  threshold = 0.7,
): OcrTableReviewCell[] {
  return model.rows.flatMap((row) =>
    row.cells.filter((cell) => cell.confidence < threshold),
  );
}

export function ocrTableReviewModelToWriterTableData(
  model: OcrTableReviewModel,
): WriterTableData {
  const columns = model.columns.map((column) => ({
    id: column.id,
    label: column.label,
    width: column.width,
    style: column.style ? structuredClone(column.style) : {alignment:'left' as const},
  }));

  const rows: WriterTableRow[] = model.rows.map((row) => ({
    id: row.id,
    height: row.height,
    cells: columns.map((_, columnIndex) => {
      const reviewCell = row.cells[columnIndex];

      return reviewCellToWriterCell(
        reviewCell ?? createEmptyReviewCell(row.rowIndex, columnIndex),
      );
    }),
  }));

  const restoreHeader=model.sourceHeaderInLabels&&!model.hasHeaderRow;
  if(restoreHeader){
    for(const row of rows)for(const cell of row.cells)if(cell.mergedInto)cell.mergedInto={...cell.mergedInto,rowIndex:cell.mergedInto.rowIndex+1};
    rows.unshift({id:'ocr-source-header',cells:columns.map((column,c)=>({id:'ocr-source-header-'+c,text:column.label,style:{bold:true}}))});
  }
  return recoverWriterTableDataForLayout({
    hasHeaderRow: model.hasHeaderRow,
    columns,
    rows,
    defaultCellStyle: model.defaultCellStyle ? structuredClone(model.defaultCellStyle) : {
      fontFamily: 'Aptos',
      fontSize: 10,
      textColor: '#111827',
      padding: 6,
      alignment: 'left',
      verticalAlign: 'top',
      borders: {
        top: { style: 'single', color: '#CBD5E1', width: 0.5 },
        right: { style: 'single', color: '#CBD5E1', width: 0.5 },
        bottom: { style: 'single', color: '#CBD5E1', width: 0.5 },
        left: { style: 'single', color: '#CBD5E1', width: 0.5 },
      },
    },
    headerCellStyle: model.hasHeaderRow
      ? model.headerCellStyle ? structuredClone(model.headerCellStyle) : {
          bold: true,
          alignment: 'center',
          verticalAlign: 'middle',
          backgroundColor: '#E2E8F0',
        }
      : undefined,
  });
}

export function ocrTableReviewModelToPlainText(
  model: OcrTableReviewModel,
): string {
  const header = model.hasHeaderRow || model.sourceHeaderInLabels
    ? `${model.columns.map((column) => column.label).join('\t')}\n`
    : '';

  const body = model.rows
    .map((row) => row.cells.map((cell) => cell.text).join('\t'))
    .join('\n');

  return `${header}${body}`.trim();
}

function createEmptyReviewCell(
  rowIndex: number,
  columnIndex: number,
): OcrTableReviewCell {
  return {
    id: `ocr-review-cell-${rowIndex + 1}-${columnIndex + 1}`,
    rowIndex,
    columnIndex,
    originalText: '',
    text: '',
    confidence: 0,
    edited: false,
  };
}

function reviewCellToWriterCell(
  cell: OcrTableReviewCell,
): WriterTableCell {
  return {
    id: cell.id,
    text: cell.text,
    ...(cell.runs ? {runs:runsFor(cell.text,cell.runs)} : {}),
    colSpan: cell.colSpan,
    rowSpan: cell.rowSpan,
    mergedInto:cell.mergedInto,
    style: cell.style ? structuredClone(cell.style) : cell.confidence < 0.7 && cell.text.trim() && !cell.mergedInto ? {backgroundColor:'#FEF3C7'} : undefined,
  };
}

