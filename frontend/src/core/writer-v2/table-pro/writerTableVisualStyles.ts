import { fitFrameTracks } from '../../../../packages/table-pro/src/fixed-frame.js';
import type {
  WriterElementV2,
  WriterTableBorder,
  WriterTableCell,
  WriterTableCellStyle,
  WriterTableColumn,
  WriterTableData,
} from '../types';

export interface WriterTableResolvedCellStyle {
  alignment?: NonNullable<WriterTableCellStyle['alignment']>;
  verticalAlign?: NonNullable<WriterTableCellStyle['verticalAlign']>;
  fontFamily?: string;
  fontSize?: number;
  textColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  backgroundColor?: string;
  padding?: number;
  borders?: WriterTableCellStyle['borders'];
}

export interface WriterTableResolvedCell {
  key: string;
  text: string;
  runs?: import('../../../../packages/table-pro/src/content.js').TextRun[];
  rowIndex: number;
  columnIndex: number;
  isHeader: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  style: WriterTableResolvedCellStyle;
  colSpan?: number;
  rowSpan?: number;
}

export interface WriterTableVisualModel {
  width: number;
  height: number;
  hasHeaderRow: boolean;
  headerHeight: number;
  columnWidths: number[];
  bodyRowHeights: number[];
  headerCells: WriterTableResolvedCell[];
  bodyCells: WriterTableResolvedCell[];
}

export function buildWriterTableVisualModel(input: {
  element: WriterElementV2;
  width: number;
  height: number;
  minColumnWidth?: number;
  minRowHeight?: number;
  defaultHeaderHeight?: number;
}): WriterTableVisualModel | null {
  const tableData = input.element.tableData;

  if (!isValidTableData(tableData)) {
    return null;
  }

  if (!Number.isFinite(input.width) || !Number.isFinite(input.height) || input.width <= 0 || input.height <= 0) return null;
  // Model sizes are physical points. Scale the entire geometry for the viewport,
  // not the authored weights. PDF export calls this with physical point sizes.
  const scaleX = input.element.rect.width > 0 ? input.width / input.element.rect.width : 1;
  const scaleY = input.element.rect.height > 0 ? input.height / input.element.rect.height : 1;
  const minColumnWidth = input.minColumnWidth ?? 16 * scaleX;
  const minRowHeight = input.minRowHeight ?? 16 * scaleY;
  const hasHeaderRow = tableData.hasHeaderRow !== false;
  const headerHeight = hasHeaderRow
    ? tableData.rows.length === 0 ? input.height : Math.min(
        Math.max(0, input.height - Math.min(minRowHeight * tableData.rows.length, input.height / 2)),
        Math.max(minRowHeight, input.defaultHeaderHeight ?? 24 * scaleY),
      )
    : 0;
  const columnWidths = fitFrameTracks(
    tableData.columns.map(column => column.width === undefined ? undefined : column.width * scaleX),
    input.width, minColumnWidth,
  );
  const bodyHeight = Math.max(0, input.height - headerHeight);
  const bodyRowHeights = fitFrameTracks(
    tableData.rows.map(row => row.height === undefined ? undefined : row.height * scaleY),
    bodyHeight, minRowHeight,
  );

  const headerCells: WriterTableResolvedCell[] = [];
  const bodyCells: WriterTableResolvedCell[] = [];

  if (hasHeaderRow) {
    let x = 0;

    tableData.columns.forEach((column, columnIndex) => {
      const width = columnWidths[columnIndex] ?? minColumnWidth;

      headerCells.push({
        key: `header:${column.id}`,
        text: column.label ?? column.id,
        rowIndex: -1,
        columnIndex,
        isHeader: true,
        width,
        height: headerHeight,
        x,
        y: 0,
        style: resolveHeaderCellStyle(tableData, column, input.element),
      });

      x += width;
    });
  }

  let y = headerHeight;

  tableData.rows.forEach((row, rowIndex) => {
    let x = 0;
    const height = bodyRowHeights[rowIndex] ?? minRowHeight;

    tableData.columns.forEach((column, columnIndex) => {
      const cell = row.cells[columnIndex];
      const width = columnWidths[columnIndex] ?? minColumnWidth;

      if (!cell?.mergedInto) {
        const colSpan = clampSpan(cell?.colSpan, columnIndex, tableData.columns.length);
        const rowSpan = clampSpan(cell?.rowSpan, rowIndex, tableData.rows.length);

        const spannedWidth = sumSpan(columnWidths, columnIndex, colSpan);
        const spannedHeight = sumSpan(bodyRowHeights, rowIndex, rowSpan);

        bodyCells.push({
          key: `body:${row.id}:${column.id}:${cell?.id ?? columnIndex}`,
          text: cell?.text ?? '',
          runs: cell?.runs,
          rowIndex,
          columnIndex,
          isHeader: false,
          width: spannedWidth,
          height: spannedHeight,
          x,
          y,
          style: resolveBodyCellStyle(tableData, column, cell, input.element),
          colSpan,
          rowSpan,
        });
      }

      x += width;
    });

    y += height;
  });

  return {
    width: input.width,
    height: input.height,
    hasHeaderRow,
    headerHeight,
    columnWidths,
    bodyRowHeights,
    headerCells,
    bodyCells,
  };
}

export function writerTableCellStyleToCss(
  style: WriterTableResolvedCellStyle,
  scale = 1,
): React.CSSProperties {
  return {
    fontFamily: style.fontFamily,
    fontSize: style.fontSize === undefined ? undefined : style.fontSize * scale,
    color: style.textColor,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecoration: textDecorationFromStyle(style),
    backgroundColor: style.backgroundColor,
    padding: `${(style.padding ?? 4) * scale}px`,
    textAlign: style.alignment ?? 'left',
    alignItems: verticalAlignToFlex(style.verticalAlign),
    justifyContent: horizontalAlignToFlex(style.alignment),
    borderTop: borderToCss(style.borders?.top, scale),
    borderRight: borderToCss(style.borders?.right, scale),
    borderBottom: borderToCss(style.borders?.bottom, scale),
    borderLeft: borderToCss(style.borders?.left, scale),
    overflow: 'hidden',
    boxSizing: 'border-box',
    display: 'flex',
  };
}

export function defaultTableBorderCss(): string {
  return '1px solid #CBD5E1';
}

function resolveHeaderCellStyle(
  tableData: WriterTableData,
  column: WriterTableColumn,
  element: WriterElementV2,
): WriterTableResolvedCellStyle {
  return mergeResolvedStyles(
    elementStyleToCellStyle(element),
    tableData.defaultCellStyle,
    column.style,
    {
      bold: true,
      alignment: 'center',
      verticalAlign: 'middle',
      backgroundColor: '#F1F5F9',
      padding: 6,
      borders: defaultBorders(),
    },
    tableData.headerCellStyle,
  );
}

function resolveBodyCellStyle(
  tableData: WriterTableData,
  column: WriterTableColumn,
  cell: WriterTableCell | undefined,
  element: WriterElementV2,
): WriterTableResolvedCellStyle {
  return mergeResolvedStyles(
    elementStyleToCellStyle(element),
    {
      padding: 4,
      alignment: 'left',
      verticalAlign: 'top',
      borders: defaultBorders(),
    },
    tableData.defaultCellStyle,
    column.style,
    cell?.style,
  );
}

function elementStyleToCellStyle(
  element: WriterElementV2,
): WriterTableCellStyle {
  return {
    fontFamily: element.style.fontFamily,
    fontSize: element.style.fontSize,
    textColor: element.style.textColor,
  };
}

function mergeResolvedStyles(
  ...styles: Array<WriterTableCellStyle | undefined>
): WriterTableResolvedCellStyle {
  const result: WriterTableResolvedCellStyle = {};

  for (const style of styles) {
    if (!style) continue;

    result.alignment = style.alignment ?? result.alignment;
    result.verticalAlign = style.verticalAlign ?? result.verticalAlign;
    result.fontFamily = style.fontFamily ?? result.fontFamily;
    result.fontSize = style.fontSize ?? result.fontSize;
    result.textColor = style.textColor ?? result.textColor;
    result.bold = style.bold ?? result.bold;
    result.italic = style.italic ?? result.italic;
    result.underline = style.underline ?? result.underline;
    result.strikethrough = style.strikethrough ?? result.strikethrough;
    result.backgroundColor = style.backgroundColor ?? result.backgroundColor;
    result.padding = style.padding ?? result.padding;
    result.borders = mergeBorders(result.borders, style.borders);
  }

  return result;
}

function clampSpan(span: number | undefined, index: number, count: number): number {
  return Math.max(1, Math.min(Number.isFinite(span) ? Math.trunc(span!) : 1, count - index));
}

function mergeBorders(
  base: WriterTableCellStyle['borders'],
  next: WriterTableCellStyle['borders'],
): WriterTableCellStyle['borders'] {
  if (!base && !next) return undefined;

  return {
    top: next?.top ?? base?.top,
    right: next?.right ?? base?.right,
    bottom: next?.bottom ?? base?.bottom,
    left: next?.left ?? base?.left,
  };
}

function defaultBorders(): WriterTableCellStyle['borders'] {
  const border: WriterTableBorder = {
    style: 'single',
    color: '#CBD5E1',
    width: 0.5,
  };

  return {
    top: border,
    right: border,
    bottom: border,
    left: border,
  };
}

function borderToCss(border: WriterTableBorder | undefined, scale = 1): string {
  if (!border) return scale === 1 ? defaultTableBorderCss() : `${scale}px solid #CBD5E1`;

  if (border.style === 'none' || border.width === 0) {
    return '0 solid transparent';
  }

  const cssStyle = borderStyleToCss(border.style);
  const width = Math.max(0, border.width ?? 0.5) * scale;
  const color = border.color ?? '#CBD5E1';

  return `${width}px ${cssStyle} ${color}`;
}

function borderStyleToCss(
  style: WriterTableBorder['style'],
): 'solid' | 'dashed' | 'dotted' | 'double' {
  if (style === 'dashed') return 'dashed';
  if (style === 'dotted') return 'dotted';
  if (style === 'double') return 'double';
  return 'solid';
}

function horizontalAlignToFlex(
  alignment: WriterTableCellStyle['alignment'],
): React.CSSProperties['justifyContent'] {
  if (alignment === 'center') return 'center';
  if (alignment === 'right') return 'flex-end';
  return 'flex-start';
}

function verticalAlignToFlex(
  verticalAlign: WriterTableCellStyle['verticalAlign'],
): React.CSSProperties['alignItems'] {
  if (verticalAlign === 'middle') return 'center';
  if (verticalAlign === 'bottom') return 'flex-end';
  return 'flex-start';
}

function textDecorationFromStyle(
  style: WriterTableResolvedCellStyle,
): string | undefined {
  const values: string[] = [];

  if (style.underline) values.push('underline');
  if (style.strikethrough) values.push('line-through');

  return values.length > 0 ? values.join(' ') : undefined;
}

function isValidTableData(
  tableData: WriterTableData | undefined,
): tableData is WriterTableData {
  return !!tableData
    && Array.isArray(tableData.columns)
    && tableData.columns.length > 0
    && Array.isArray(tableData.rows);
}

function sumSpan(
  values: number[],
  startIndex: number,
  span: number,
): number {
  let total = 0;

  for (let index = startIndex; index < startIndex + span; index += 1) {
    total += values[index] ?? 0;
  }

  return total;
}
