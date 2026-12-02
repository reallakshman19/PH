import type { PdfRect } from '../../writer-v2/types';
import type { OcrPageResult, OcrTableRow } from '../types';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';

type Entry = { id: string; bbox: PdfRect; text: string };
type Positioned<T> = { item: T; box: PdfRect };
const edge = (r: PdfRect) => r.x + r.width;
const bottom = (r: PdfRect) => r.y + r.height;
const cx = (r: PdfRect) => r.x + r.width / 2;
const cy = (r: PdfRect) => r.y + r.height / 2;
const valid = (r: PdfRect) => [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
const contains = (outer: PdfRect, inner: PdfRect, fuzz = 0) => inner.x >= outer.x - fuzz
  && inner.y >= outer.y - fuzz && edge(inner) <= edge(outer) + fuzz && bottom(inner) <= bottom(outer) + fuzz;
const intersects = (a: PdfRect, b: PdfRect) => a.x < edge(b) && edge(a) > b.x && a.y < bottom(b) && bottom(a) > b.y;
const byY = <T>(a: Positioned<T>, b: Positioned<T>) => cy(a.box) - cy(b.box) || a.box.x - b.box.x;

function rows<T>(items: Positioned<T>[], tolerance: number): Positioned<T>[][] {
  const result: Positioned<T>[][] = [];
  for (const pos of [...items].sort(byY)) {
    const last = result.at(-1);
    if (last && cy(pos.box) - cy(last[0].box) <= tolerance) last.push(pos);
    else result.push([pos]);
  }
  for (const row of result) row.sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);
  return result;
}

function tableOrder<T extends Entry>(items: Positioned<T>[], box: PdfRect, rawRows: OcrTableRow[],
  project: (box: PdfRect) => PdfRect): T[] | undefined {
  // Only an explicit rectangular table grid can outrank the engine sequence.
  const inside = items.filter(pos => intersects(pos.box, box));
  if (inside.length < 4 || rawRows.length < 2 || rawRows.length > 150) return;
  const cellCount = rawRows[0]?.cells.length ?? 0;
  if (cellCount < 2 || cellCount > 40 || rawRows.some(row => row.cells.length !== cellCount
    || row.cells.some(cell => (cell.rowSpan ?? 1) !== 1 || (cell.colSpan ?? 1) !== 1 || !valid(cell.bbox)))) return;
  const grid = rawRows.map(row => row.cells.map(cell => ({ box: project(cell.bbox), entries: [] as Positioned<T>[] }))
    .sort((a, b) => a.box.x - b.box.x)).sort((a, b) => a[0].box.y - b[0].box.y);
  for (const [r, row] of grid.entries()) {
    if (row.some(({ box: cell }, c) => !contains(box, cell, 2)
      || (c > 0 && edge(row[c - 1].box) > cell.x + 1)
      || (r > 0 && (bottom(grid[r - 1][c].box) > cell.y + 1
        || Math.abs(cx(grid[r - 1][c].box) - cx(cell)) > Math.max(3, cell.width * .15))))) return;
  }
  const all = grid.flat();
  for (const pos of inside) {
    const owners = all.filter(cell => contains(cell.box, pos.box, 1));
    if (owners.length !== 1) return; // Crossing a wall is not a cell assignment.
    owners[0].entries.push(pos);
  }
  if (grid.some(row => row.filter(cell => cell.entries.length > 0).length < 2)) return;
  const insideSet = new Set(inside);
  const first = items.indexOf(inside[0]);
  if (items.slice(first, first + inside.length).some(pos => !insideSet.has(pos))) return;
  const orderedInside = all.flatMap(cell => rows(cell.entries, 3).flat().map(({ item }) => item));
  return [...items.slice(0, first).map(pos => pos.item), ...orderedInside, ...items.slice(first + inside.length).map(pos => pos.item)];
}

/** Reorder only the invisible write sequence, never box coordinates or OCR result objects. */
export function orderSearchablePdfItems<T extends Entry>(page: OcrPageResult, items: T[], layer: 'word' | 'line'): T[] {
  const transform = page.viewportTransform;
  if (page.pageType !== 'scanned' || page.status !== 'success' || page.geometryProvenance !== 'pdf-user-space-v2'
    || !transform || transform.length !== 6 || transform.some(n => !Number.isFinite(n))
    || transform[0] <= 0 || transform[3] >= 0 || transform[1] !== 0 || transform[2] !== 0
    || (page.orientationDeg ?? 0) !== 0 || items.length < 4 || items.length > 5000
    || page.words?.some(w => w.source === 'native-pdf') || page.lines?.some(l => l.source === 'native-pdf')
    || items.some(item => !valid(item.bbox) || /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(item.text))) return items;
  const project = (box: PdfRect) => projectRectWithAffineTransform(box, transform);
  const placed = items.map(item => ({ item, box: project(item.bbox) }));
  if (placed.some(pos => !valid(pos.box))) return items;
  const tables = page.blocks.filter(block => block.type === 'table');
  if (tables.length !== 0) {
    if (tables.length !== 1 || !tables[0].rows || !valid(tables[0].rect) || !tables[0].wordIds?.length) return items;
    const bounds = project(tables[0].rect);
    const claimed = new Set(tables[0].wordIds);
    const intersecting = placed.filter(pos => intersects(pos.box, bounds)).map(pos => pos.item.id);
    const tableWordIds = layer === 'word' ? intersecting
      : intersecting.flatMap(id => page.lines?.find(line => line.id === id)?.wordIds ?? []);
    const owned = new Set(tableWordIds);
    if (claimed.size !== tables[0].wordIds.length || owned.size !== tableWordIds.length
      || owned.size !== claimed.size || tableWordIds.some(id => !claimed.has(id))) return items;
    return tableOrder(placed, bounds, tables[0].rows, project) ?? items;
  }

  const lines = page.lines;
  if (!lines || lines.length < 6 || lines.length > 250 || lines.some(line => !valid(line.bbox)
    || line.text.trim().split(/\s+/u).length < 3)) return items;
  const allLines = lines.map(item => ({ item, box: project(item.bbox) }));
  const heights = allLines.map(line => line.box.height).sort((a, b) => a - b);
  const h = heights[Math.floor(heights.length / 2)];
  const sortX = [...allLines].sort((a, b) => a.box.x - b.box.x);
  const breaks: number[] = [];
  let right = edge(sortX[0].box);
  for (let j = 1; j < sortX.length; j++) {
    if (sortX[j].box.x - right >= Math.max(20, 1.8 * h)) breaks.push(j);
    right = Math.max(right, edge(sortX[j].box));
  }
  if (breaks.length !== 1) return items;
  const lanes = [sortX.slice(0, breaks[0]).sort(byY), sortX.slice(breaks[0]).sort(byY)];
  const [left, rightLane] = lanes;
  const verticalOverlap = Math.min(bottom(left.at(-1)!.box), bottom(rightLane.at(-1)!.box))
    - Math.max(left[0].box.y, rightLane[0].box.y);
  if (verticalOverlap < 2 * h || lanes.some(lane => lane.length < 3
    || lane.some(({ box }, i) => (i > 0 && box.y < bottom(lane[i - 1].box) - h * .2))
    || Math.max(...lane.map(l => l.box.x)) - Math.min(...lane.map(l => l.box.x)) > h)) return items;
  // A regular row-aligned grid is ambiguous without explicit table ownership.
  if (left.every(l => rightLane.some(r => Math.abs(cy(l.box) - cy(r.box)) <= h * .3))
    || rightLane.every(r => left.some(l => Math.abs(cy(l.box) - cy(r.box)) <= h * .3))) return items;

  const itemIds = new Map(placed.map(pos => [pos.item.id, pos]));
  if (itemIds.size !== placed.length) return items;
  const collected: T[] = [];
  for (const line of lanes.flat()) {
    const ids = layer === 'line' ? [line.item.id] : line.item.wordIds;
    if (ids.length === 0) return items;
    const owned: Positioned<T>[] = [];
    for (const id of ids) {
      const found = itemIds.get(id);
      if (!found || !contains(line.box, found.box, 2)) return items;
      owned.push(found);
      itemIds.delete(id);
    }
    collected.push(...owned.sort((a, b) => a.box.x - b.box.x).map(pos => pos.item));
  }
  return itemIds.size === 0 ? collected : items;
}
