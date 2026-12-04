import { rgbaToGrayscale } from '../preprocessing/ocrImagePreprocessor';
import { detectRuledTableGrid, interpolateRow, type DraftPoint, type DraftRect, type TableGrid } from './verifiedTableGeometry';
import { sampleVerifiedTableGray } from './verifiedTableSampling';
import type { VerifiedTableCell } from './verifiedTableTypes';

const RULE_INSET = 3;
const MAX_CELLS = 36;

export interface VerifiedTableCellSource {
  cell: VerifiedTableCell;
  upper: DraftPoint[];
  lower: DraftPoint[];
  xScale: number;
  yScale: number;
}

export function mapVerifiedTableCells(
  grid: TableGrid,
  analysisWidth: number,
  analysisHeight: number,
  rasterWidth: number,
  rasterHeight: number,
): VerifiedTableCellSource[][] | null {
  if ((grid.rows.length - 1) * (grid.columns.length - 1) > MAX_CELLS) return null;

  const xScale = rasterWidth / analysisWidth;
  const yScale = rasterHeight / analysisHeight;
  const rows: VerifiedTableCellSource[][] = [];

  for (let row = 1; row < grid.rows.length; row++) {
    const upper = grid.rows[row - 1];
    const lower = grid.rows[row];
    const cells: VerifiedTableCellSource[] = [];
    for (let column = 1; column < grid.columns.length; column++) {
      const left = grid.columns[column - 1] + RULE_INSET;
      const right = grid.columns[column] - RULE_INSET;
      const xs = [left, ...lower.filter(point => point.x > left && point.x < right).map(point => point.x), right];
      const top = Math.min(...xs.map(x => interpolateRow(upper, x) + RULE_INSET));
      const bottom = Math.max(...xs.map(x => interpolateRow(lower, x) - RULE_INSET));
      const x = Math.max(0, Math.floor(left * xScale));
      const y = Math.max(0, Math.floor(top * yScale));
      const width = Math.min(rasterWidth, Math.ceil(right * xScale)) - x;
      const height = Math.min(rasterHeight, Math.ceil(bottom * yScale)) - y;
      if (width < 1 || height < 1) return null;

      cells.push({
        cell: { id: 'r' + row + 'c' + column, text: '', status: 'unread', sourceRect: { x, y, width, height } },
        upper,
        lower,
        xScale,
        yScale,
      });
    }
    rows.push(cells);
  }
  return rows;
}

export function locateVerifiedTable(bitmap: ImageBitmap): VerifiedTableCellSource[][] | null {
  const scale = Math.min(1, 850 / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  if (width < 90 || height < 65) return null;

  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('The browser could not allocate the table analysis canvas.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, 0, 0);
  const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
  canvas.width = 0;
  canvas.height = 0;
  const gray = rgbaToGrayscale(pixels, bitmap.width, bitmap.height);
  const sampled = sampleVerifiedTableGray(gray, bitmap.width, bitmap.height, width, height);
  const grid = detectRuledTableGrid(sampled, width, height);
  return grid ? mapVerifiedTableCells(grid, width, height, bitmap.width, bitmap.height) : null;
}

/** Rectify only within the two printed row boundaries, keeping the original crop rect alongside it. */
export function rectifyVerifiedTableCell(
  bitmap: ImageBitmap,
  source: VerifiedTableCellSource,
  recoverRuleBleed = false,
): OffscreenCanvas {
  const { upper, lower, xScale, yScale } = source;
  const box = source.cell.sourceRect;
  // Rule detection is allowed to locate the near side of a thick line. A
  // failed read may retry a little farther inside, without moving the source
  // highlight or changing any reading that already has evidence.
  const extra = recoverRuleBleed ? Math.min(4, box.width / xScale * .08, box.height / yScale * .08) : 0;
  const insetX = Math.floor(extra * xScale);
  const width = box.width - insetX * 2;
  const rowInset = RULE_INSET + extra;
  const middle = (box.x + box.width / 2) / xScale;
  const height = Math.max(1, Math.ceil((interpolateRow(lower, middle)
    - interpolateRow(upper, middle) - 2 * rowInset) * yScale));
  const canvas = new OffscreenCanvas(width + 12, height + 12);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('The browser could not allocate a table cell canvas.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let x = 0; x < width; x++) {
    const inputX = box.x + insetX + x;
    const start = (interpolateRow(upper, inputX / xScale) + rowInset) * yScale;
    const end = (interpolateRow(lower, inputX / xScale) - rowInset) * yScale;
    if (end > start) ctx.drawImage(bitmap, inputX, start, 1, end - start, x + 6, 6, 1, height);
  }
  return canvas;
}

/** Explicit rectangular source correction. Reuse the original rectification
 * function and its rule inset convention; do not change any original cell.
 * The corrected rectangle is a content crop in original raster pixels. */
export function correctedVerifiedTableCellSource(cell:VerifiedTableCell,box:DraftRect,width:number,height:number):VerifiedTableCellSource {
  const {x,y,width:w,height:h}=box;
  if(![x,y,w,h].every(Number.isFinite)||x<0||y<0||w<3||h<4||x+w>width||y+h>height)
    throw new RangeError('Cell crop must be inside the original image.');
  const left=Math.floor(x),top=Math.floor(y),right=Math.ceil(x+w),bottom=Math.ceil(y+h);
  const sourceRect={x:left,y:top,width:right-left,height:bottom-top};
  return {
    cell:{id:cell.id,text:'',status:'unread',sourceRect},
    upper:[{x:left,y:top-RULE_INSET},{x:right,y:top-RULE_INSET}],
    lower:[{x:left,y:bottom+RULE_INSET},{x:right,y:bottom+RULE_INSET}],
    xScale:1,yScale:1,
  };
}
