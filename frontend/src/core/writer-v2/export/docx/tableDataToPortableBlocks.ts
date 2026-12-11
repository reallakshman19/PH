import { recoverWriterTableDataForLayout } from '../../table-pro/writerTableStructureActions';
import { resolvedWriterRuns } from '../../table-pro/writerTableRichText';
import { pxToPt } from '../../../../../packages/table-pro/src/writer-adapter.js';
import type { TextRun } from '../../../../../packages/table-pro/src/content.js';
import { getWriterTableFlowGroups } from '../writerTableFlowAllocator';
import type {
  WriterElementV2,
  WriterTableCellStyle,
  WriterTableData,
} from '../../types';
import type {
  PortableExportBlock,
  PortableTableBlock,
  PortableTableCellStyle,
  WriterDocxExportDiagnostic,
} from './types';
import { createWriterDocxDiagnostic } from './diagnostics';

export interface TableDataToPortableBlocksResult {
  block: PortableTableBlock | null;
  diagnostics: WriterDocxExportDiagnostic[];
}

export function tableDataToPortableBlock(
  element: WriterElementV2,
): TableDataToPortableBlocksResult {
  const diagnostics: WriterDocxExportDiagnostic[] = [];
  let tableData = element.tableData;

  if (!isValidWriterTableData(tableData)) {
    diagnostics.push(
      createWriterDocxDiagnostic(
        'warning',
        'INVALID_TABLE_DATA',
        'Table element has missing or invalid tableData. It will be exported as fallback text.',
        element,
      ),
    );

    return {
      block: null,
      diagnostics,
    };
  }

  const rows: PortableTableBlock['rows'] = [];
  const widths=tableData.columns.map(c=>c.width);
  const columnWidths=widths.every((v):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0)?widths:undefined;
  const flow = element.flowToPages === true || element.pdfFlowSlots !== undefined;
  const keep = new Set<number>();
  if (flow) {
    let groups: ReturnType<typeof getWriterTableFlowGroups>;
    try { groups = getWriterTableFlowGroups(tableData); }
    catch {
      tableData = recoverWriterTableDataForLayout(tableData);
      groups = getWriterTableFlowGroups(tableData);
      diagnostics.push(createWriterDocxDiagnostic('warning','INVALID_TABLE_DATA','Recovered inconsistent merged cells for export; editable source unchanged.',element));
    }
    for (const group of groups) {
      for (let r = group.start; r + 1 < group.end; r++) keep.add(r);
    }
  }

  if (tableData.hasHeaderRow !== false) {
    rows.push({
      ...(flow ? { repeatHeader: true, cantSplit: true, keepWithNext: true } : {}),
      cells: tableData.columns.map((column) => ({
        width: column.width,
        style: mergeCellStyles(
          tableData.defaultCellStyle,
          column.style,
          tableData.headerCellStyle,
          {
            bold: true,
            backgroundColor: tableData.headerCellStyle?.backgroundColor ?? '#F1F5F9',
          },
        ),
        children: [
          createParagraph(column.label ?? column.id, element, {
            ...tableData.defaultCellStyle,
            ...column.style,
            ...tableData.headerCellStyle,
            bold: tableData.headerCellStyle?.bold ?? true,
          }),
        ],
      })),
    });
  }

  for (const [index, row] of tableData.rows.entries()) {
    rows.push({
      minHeight: row.height,
      ...(flow ? { cantSplit: true, keepWithNext: keep.has(index) } : {}),
      cells: tableData.columns.flatMap((column, columnIndex) => {
        const cell = row.cells[columnIndex];

        if (cell?.mergedInto) {
          return [];
        }

        const mergedStyle = mergeCellStyles(
          tableData.defaultCellStyle,
          column.style,
          cell?.style,
        );

        return [
          {
            width: columnWidths?columnWidths.slice(columnIndex,columnIndex+(cell?.colSpan??1)).reduce((a,b)=>a+b,0):column.width,
            colSpan: cell?.colSpan,
            rowSpan: cell?.rowSpan,
            style: mergedStyle,
            children: [
              createParagraph(cell?.text ?? '', element, mergedStyle, cell?.runs),
            ],
          },
        ];
      }),
    });
  }

  return {
    block: {
      type: 'table',
      elementId: element.id,
      elementType: element.type,
      pageIndex: element.pageIndex,
      ...(columnWidths?{columnWidths}:{}),
      rows,
    },
    diagnostics,
  };
}

function isValidWriterTableData(
  tableData: WriterTableData | undefined,
): tableData is WriterTableData {
  return !!tableData
    && Array.isArray(tableData.columns)
    && tableData.columns.length > 0
    && Array.isArray(tableData.rows);
}

function mergeCellStyles(
  ...styles: Array<WriterTableCellStyle | PortableTableCellStyle | undefined>
): PortableTableCellStyle | undefined {
  const merged: PortableTableCellStyle = {};

  for (const style of styles) {
    if (!style) continue;

    Object.assign(merged, {
      alignment: style.alignment ?? merged.alignment,
      verticalAlign: style.verticalAlign ?? merged.verticalAlign,
      fontFamily: style.fontFamily ?? merged.fontFamily,
      fontSize: style.fontSize ?? merged.fontSize,
      textColor: style.textColor ?? merged.textColor,
      bold: style.bold ?? merged.bold,
      italic: style.italic ?? merged.italic,
      underline: style.underline ?? merged.underline,
      strikethrough: style.strikethrough ?? merged.strikethrough,
      backgroundColor: style.backgroundColor ?? merged.backgroundColor,
      padding: style.padding ?? merged.padding,
      sourceInsets:style.sourceInsets?{...style.sourceInsets}:merged.sourceInsets,
      sourceAlignment:style.sourceAlignment??merged.sourceAlignment,
      borders: mergeBorders(merged.borders, style.borders),
    });
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeBorders(
  base: PortableTableCellStyle['borders'],
  next: WriterTableCellStyle['borders'] | PortableTableCellStyle['borders'] | undefined,
): PortableTableCellStyle['borders'] {
  if (!base && !next) return undefined;

  return {
    top: next?.top ?? base?.top,
    right: next?.right ?? base?.right,
    bottom: next?.bottom ?? base?.bottom,
    left: next?.left ?? base?.left,
  };
}

function createParagraph(
  text: string,
  element: WriterElementV2,
  cellStyle?: PortableTableCellStyle,
  runs?: TextRun[],
): PortableExportBlock {
  if (runs?.length) return { type:'paragraph', elementId:element.id, elementType:element.type, pageIndex:element.pageIndex,
    alignment:cellStyle?.alignment,
    children:resolvedWriterRuns(text,runs,{fontFamily:element.style.fontFamily,fontSize:element.style.fontSize,textColor:element.style.textColor,...cellStyle}).map(run=>({
      text:run.text.replace(/\r\n?/g,'\n'),style:{fontFamily:run.fontFamily,fontSize:run.size===undefined?undefined:pxToPt(run.size),color:run.color,
        bold:run.bold,italic:run.italic,underline:run.underline,strikethrough:run.strikethrough,script:run.script},
    })),
  };
  return {
    type: 'paragraph',
    elementId: element.id,
    elementType: element.type,
    pageIndex: element.pageIndex,
    alignment: cellStyle?.alignment,
    children: [
      {
        text: text.replace(/\r\n?/g, '\n'),
        style: {
          fontFamily: cellStyle?.fontFamily ?? element.style.fontFamily,
          fontSize: cellStyle?.fontSize ?? element.style.fontSize,
          color: cellStyle?.textColor ?? element.style.textColor,
          bold: cellStyle?.bold,
          italic: cellStyle?.italic,
          underline: cellStyle?.underline,
          strikethrough: cellStyle?.strikethrough,
        },
      },
    ],
  };
}
