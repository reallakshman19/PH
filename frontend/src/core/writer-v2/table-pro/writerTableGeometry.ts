import { buildWriterTableVisualModel } from './writerTableVisualStyles';
import type {
  PdfRect,
  WriterElementV2,
} from '../types';
import type {
  WriterTableCellAddress,
  WriterTableSelection,
} from './writerTableSelection';
import {
  createRectangularTableSelection,
  createSingleCellSelection,
} from './writerTableSelection';

export interface WriterTableGridRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WriterTableGridCell {
  rowIndex: number;
  columnIndex: number;
  colSpan: number;
  rowSpan: number;
  rect: WriterTableGridRect;
}

export interface WriterTableColumnHandle {
  columnIndex: number;
  x: number;
  y: number;
  height: number;
}

export interface WriterTableRowHandle {
  rowIndex: number;
  x: number;
  y: number;
  width: number;
}

export interface WriterTableGridLayout {
  tableRect: WriterTableGridRect;
  bodyRect: WriterTableGridRect;
  hasHeaderRow: boolean;
  headerHeight: number;

  /**
   * Backward-compatible first body row height.
   */
  rowHeight: number;

  rowHeights: number[];
  columnWidths: number[];
  cells: WriterTableGridCell[];
  columnHandles: WriterTableColumnHandle[];
  rowHandles: WriterTableRowHandle[];
}

export interface WriterTableResizeHit {
  type: 'column' | 'row';
  index: number;
}

export function computeWriterTableGridLayout(input: {
  element: WriterElementV2;
  rect?: PdfRect | WriterTableGridRect;
  minColumnWidth?: number;
  minRowHeight?: number;
  headerHeight?: number;
}): WriterTableGridLayout | null {
  const rect = input.rect ?? input.element.rect;
  const visual = buildWriterTableVisualModel({
    element: input.element, width: rect.width, height: rect.height,
    minColumnWidth: input.minColumnWidth, minRowHeight: input.minRowHeight,
    defaultHeaderHeight: input.headerHeight,
  });
  if (!visual) return null;
  const { hasHeaderRow, headerHeight, columnWidths, bodyRowHeights: rowHeights } = visual;
  const bodyHeight = rect.height - headerHeight;
  const columnX = buildColumnPositions(rect.x, columnWidths);
  const rowY = buildRowBottomPositions({ bodyTopY: rect.y + bodyHeight, rowHeights });
  // Rendering uses a top-left origin; the existing Writer interaction overlay
  // uses bottom-left local coordinates. Convert each exact rendered cell once.
  const cells: WriterTableGridCell[] = visual.bodyCells.map(cell => ({
    rowIndex: cell.rowIndex, columnIndex: cell.columnIndex,
    colSpan: cell.colSpan ?? 1, rowSpan: cell.rowSpan ?? 1,
    rect: {
      x: rect.x + cell.x, y: rect.y + rect.height - cell.y - cell.height,
      width: cell.width, height: cell.height,
    },
  }));

  const columnHandles: WriterTableColumnHandle[] = [];

  for (let columnIndex = 0; columnIndex < columnWidths.length - 1; columnIndex += 1) {
    columnHandles.push({
      columnIndex,
      x: columnX[columnIndex + 1] ?? rect.x,
      y: rect.y,
      height: rect.height,
    });
  }

  const rowHandles: WriterTableRowHandle[] = [];

  for (let rowIndex = 0; rowIndex < rowHeights.length - 1; rowIndex += 1) {
    rowHandles.push({
      rowIndex,
      x: rect.x,
      y: rowY[rowIndex] ?? rect.y,
      width: rect.width,
    });
  }

  return {
    tableRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    bodyRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: bodyHeight,
    },
    hasHeaderRow,
    headerHeight,
    rowHeight: rowHeights[0] ?? 0,
    rowHeights,
    columnWidths,
    cells,
    columnHandles,
    rowHandles,
  };
}

export function hitTestWriterTableCell(
  layout: WriterTableGridLayout,
  point: { x: number; y: number },
): WriterTableCellAddress | null {
  for (const cell of layout.cells) {
    if (pointInRect(point, cell.rect)) {
      return {
        elementId: '',
        rowIndex: cell.rowIndex,
        columnIndex: cell.columnIndex,
      };
    }
  }

  return null;
}

export function hitTestWriterTableResizeHandle(
  layout: WriterTableGridLayout,
  point: { x: number; y: number },
  tolerance = 5,
): WriterTableResizeHit | null {
  for (const handle of layout.columnHandles) {
    if (
      Math.abs(point.x - handle.x) <= tolerance
      && point.y >= handle.y
      && point.y <= handle.y + handle.height
    ) {
      return {
        type: 'column',
        index: handle.columnIndex,
      };
    }
  }

  for (const handle of layout.rowHandles) {
    if (
      Math.abs(point.y - handle.y) <= tolerance
      && point.x >= handle.x
      && point.x <= handle.x + handle.width
    ) {
      return {
        type: 'row',
        index: handle.rowIndex,
      };
    }
  }

  return null;
}

export function createTableSelectionFromDrag(input: {
  elementId: string;
  anchor: WriterTableCellAddress;
  current: WriterTableCellAddress;
}): WriterTableSelection {
  return createRectangularTableSelection({
    elementId: input.elementId,
    startRowIndex: input.anchor.rowIndex,
    startColumnIndex: input.anchor.columnIndex,
    endRowIndex: input.current.rowIndex,
    endColumnIndex: input.current.columnIndex,
  });
}

export function createTableSelectionFromHit(input: {
  elementId: string;
  address: WriterTableCellAddress;
}): WriterTableSelection {
  return createSingleCellSelection(
    input.elementId,
    input.address.rowIndex,
    input.address.columnIndex,
  );
}

export function computeResizedColumnWidths(input: {
  currentWidths: number[];
  columnIndex: number;
  delta: number;
  minColumnWidth?: number;
}): number[] {
  const minColumnWidth = input.minColumnWidth ?? 16;
  const widths = [...input.currentWidths];

  const left = widths[input.columnIndex];
  const right = widths[input.columnIndex + 1];

  if (left === undefined || right === undefined) {
    return widths;
  }

  const nextLeft = Math.max(minColumnWidth, left + input.delta);
  const consumed = nextLeft - left;
  const nextRight = Math.max(minColumnWidth, right - consumed);

  if (nextRight === minColumnWidth && right - consumed < minColumnWidth) {
    const maxDelta = right - minColumnWidth;
    widths[input.columnIndex] = left + maxDelta;
    widths[input.columnIndex + 1] = minColumnWidth;
    return widths;
  }

  widths[input.columnIndex] = nextLeft;
  widths[input.columnIndex + 1] = nextRight;

  return widths;
}

function buildColumnPositions(
  startX: number,
  columnWidths: number[],
): number[] {
  const positions: number[] = [];
  let x = startX;

  for (const width of columnWidths) {
    positions.push(x);
    x += width;
  }

  return positions;
}

function buildRowBottomPositions(input: {
  bodyTopY: number;
  rowHeights: number[];
}): number[] {
  const positions: number[] = [];
  let topY = input.bodyTopY;

  for (const height of input.rowHeights) {
    const bottomY = topY - height;
    positions.push(bottomY);
    topY = bottomY;
  }

  return positions;
}

function pointInRect(
  point: { x: number; y: number },
  rect: WriterTableGridRect,
): boolean {
  return point.x >= rect.x
    && point.x <= rect.x + rect.width
    && point.y >= rect.y
    && point.y <= rect.y + rect.height;
}
