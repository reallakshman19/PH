import type { WriterTableData } from '../types';

const EPSILON = .025;

/** Verify that every covered cell points back to its one real rectangular
 * master. Return maximal consecutive groups linked by a vertical merge. */
export function getWriterTableFlowGroups(table: WriterTableData): Array<{ start: number; end: number }> {
  const nr = table.rows.length, nc = table.columns.length;
  if (!nr || !nc || nr > 2500 || nc > 100 || nr * nc > 20000) {
    throw new Error('Auto-flow needs a table with 1–2,500 rows and at most 20,000 cells.');
  }
  const owner = Array.from({ length: nr }, () => Array.from({ length: nc }, () => -1));
  const reaches = Array.from({ length: nr }, (_, i) => i + 1);
  const invalid = () => new Error('Table Auto-flow found an invalid merged cell. Repair the merge before exporting.');
  for (const [r, row] of table.rows.entries()) {
    if (row.cells.length !== nc) throw new Error('Table Auto-flow needs the same number of cells in every row. Normalize the table first.');
    for (const [c, cell] of row.cells.entries()) {
      if (!cell || typeof cell.text !== 'string') throw invalid();
      if (cell.mergedInto) {
        if (cell.text.trim()) throw new Error('A covered cell has text. Split or repair the merge before exporting.');
        const target = cell.mergedInto;
        if (!Number.isInteger(target.rowIndex) || !Number.isInteger(target.columnIndex) ||
            target.rowIndex < 0 || target.rowIndex >= nr || target.columnIndex < 0 || target.columnIndex >= nc ||
            owner[r][c] !== target.rowIndex * nc + target.columnIndex || owner[r][c] === -1) throw invalid();
        continue;
      }
      const rs = cell.rowSpan ?? 1, cs = cell.colSpan ?? 1;
      if (![rs, cs].every(n => Number.isInteger(n) && n > 0) || r + rs > nr || c + cs > nc) throw invalid();
      reaches[r] = Math.max(reaches[r], r + rs);
      for (let y = r; y < r + rs; y++) {
        for (let x = c; x < c + cs; x++) {
          if (owner[y][x] !== -1) throw invalid();
          owner[y][x] = r * nc + c;
        }
      }
    }
  }
  const groups = [];
  for (let start = 0; start < nr;) {
    let end = reaches[start];
    for (let r = start + 1; r < end; r++) end = Math.max(end, reaches[r]);
    groups.push({ start, end });
    start = end;
  }
  return groups;
}

export function allocateWriterTableFrames(
  groups: ReturnType<typeof getWriterTableFlowGroups>,
  rowHeights: readonly number[],
  headerHeight: number,
  firstHeight: number,
  continuationHeight: number,
) {
  if (![headerHeight, firstHeight, continuationHeight, ...rowHeights].every(Number.isFinite) ||
      headerHeight < 0 || firstHeight < 0 || continuationHeight <= 0 || rowHeights.some(h => h <= 0)) {
    throw new Error('Table Auto-flow page or row geometry is invalid.');
  }
  const frames = [{ start: 0, end: 0, height: 0 }];
  let frame = frames[0];
  for (const group of groups) {
    const groupHeight = rowHeights.slice(group.start, group.end).reduce((sum, h) => sum + h, 0);
    const limit = frames.length === 1 ? firstHeight : continuationHeight;
    const total = (frame.height || headerHeight) + groupHeight;
    if (total <= limit + EPSILON) {
      frame.end = group.end;
      frame.height = total;
      continue;
    }
    if (headerHeight + groupHeight > continuationHeight + EPSILON) {
      const label = group.end - group.start === 1 ? `Row ${group.end}` : `Merged rows ${group.start + 1}–${group.end}`;
      throw new Error(`${label} cannot fit on a full continuation page${headerHeight ? ' with its header' : ''}. Shorten the text, reduce the row height, widen the table, or change Page setup.`);
    }
    if (frames.length >= 64) throw new Error('Table Auto-flow exceeds 64 pages. Divide the table into smaller tables.');
    frame = { ...group, height: headerHeight + groupHeight };
    frames.push(frame);
  }
  return frames;
}

/** Fill finite, user-approved slots without reordering rows. A slot that's
 * too short for the next merged group does not consume it or emit a header. */
export function allocateApprovedWriterTableFrames(
  groups: ReturnType<typeof getWriterTableFlowGroups>,
  rowHeights: readonly number[],
  headerHeight: number,
  slotHeights: readonly number[],
) {
  if (![headerHeight, ...slotHeights, ...rowHeights].every(Number.isFinite) || headerHeight < 0 ||
    !slotHeights.length || slotHeights.length > 64 || slotHeights.some(h => h <= 0) || rowHeights.some(h => h <= 0)) {
    throw new Error('Table Auto-flow page or row geometry is invalid.');
  }
  const measured = groups.map(group => ({ ...group,
    height: rowHeights.slice(group.start, group.end).reduce((sum, h) => sum + h, 0),
  }));
  let next = 0;
  const frames = slotHeights.map(capacity => {
    const start = measured[next]?.start ?? rowHeights.length;
    let end = start;
    let height = 0;
    while (next < measured.length) {
      const group = measured[next];
      const used = (height || headerHeight) + group.height;
      if (used > capacity + EPSILON) break;
      height = used;
      end = group.end;
      next++;
    }
    return { start, end, height };
  });
  const first = measured[next]?.start;
  return { frames, unplacedRows: first === undefined ? null : { first: first + 1, last: rowHeights.length } };
}

/** Allocate one placement region at its own measured width. Existing PDF
 * regions never shrink groups to consume them. A fresh full continuation page
 * may fit a single oversized group so the cursor always advances.
 * No rows are consumed by empty regions, and headers never stand alone. */
export function allocateRecoveringTableRegion(
  groups: readonly {start:number;end:number}[], heights: readonly number[],
  headerHeight:number, capacity:number, cursor:number, fitOversized = false,
) {
  const start = groups[cursor]?.start ?? heights.length;
  let end = start, height = 0, scale = 1, next = cursor;
  if (!Number.isFinite(capacity) || capacity <= 0) return {start,end,height,scale,next};
  while (next < groups.length) {
    const group = groups[next];
    const natural = heights.slice(group.start,group.end).reduce((sum,h)=>sum+h,0);
    const total = (height || headerHeight) + natural;
    if (!Number.isFinite(total) || natural <= 0) throw new Error('Invalid measured table row height.');
    if (total <= capacity + 1e-8) {
      end=group.end; height=Math.min(capacity,total); next++; continue;
    }
    if (!height && fitOversized) {
      scale=capacity/total; height=capacity; end=group.end; next++;
    }
    break;
  }
  return {start,end,height,scale,next};
}
