export interface DraftRect { x: number; y: number; width: number; height: number }
export interface DraftPoint { x: number; y: number }
export interface TableGrid { columns: number[]; rows: DraftPoint[][] }

const peakGroups = (values: Float64Array, threshold: number, spacing: number) => {
  const peaks: number[] = [];
  let last = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < threshold) continue;
    if (i - last > spacing) peaks.push(i);
    else if (values[i] > values[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = i;
    last = i;
  }
  return peaks;
};

export function interpolateRow(points: DraftPoint[], x: number): number {
  const i = points.findIndex(point => point.x > x);
  if (i === -1) return points[points.length - 1].y;
  if (i === 0) return points[0].y;
  const a = points[i - 1], b = points[i];
  return a.y + (x - a.x) / (b.x - a.x) * (b.y - a.y);
}

/** Trace actual ruled boundaries from a strong horizontal seed. Each successive
 * stripe is anchored to observed ink. Curved and slanted rows are not flattened
 * into equally spaced boxes. Reject line crossings, ambiguous gaps and wide
 * vertical drift rather than assigning content to guessed cells. */
export function detectRuledTableGrid(gray: Uint8Array, w: number, h: number): TableGrid | undefined {
  if (w < 90 || h < 65 || w > 1000 || h > 1000 || gray.length !== w * h) return;
  const dark = (x: number, y: number, threshold = 169) =>
    x >= 0 && y >= 0 && x < w && y < h && gray[y * w + x] < threshold;
  const cols = new Float64Array(w);
  const y0 = Math.floor(h * .1), y1 = Math.ceil(h * .9);
  for (let x = 1; x < w - 1; x++) {
    for (let y = y0; y < y1; y++) if (dark(x - 1, y) || dark(x, y) || dark(x + 1, y)) cols[x]++;
    cols[x] /= y1 - y0;
  }
  const columns = peakGroups(cols, .61, Math.max(3, Math.round(w * .025)));
  if (columns.length < 3 || columns.length > 9
    || columns[0] > w * .14 || columns.at(-1)! < w * .86
    || columns.some((x, i) => i > 0 && x - columns[i - 1] < w * .045)) return;
  const left = columns[0], right = columns.at(-1)!;
  const span = right - left;
  const stripWidth = Math.max(7, Math.floor(span / 26));
  const stations = Array.from({ length: 27 }, (_, i) => Math.round(left + (right - left) * i / 26));
  const seedIndices = [17, 14, 9];
  const evidence = stations.map(x => Float64Array.from({ length: h }, (_, y) => {
    const a = Math.max(left, x - Math.floor(stripWidth / 2)), b = Math.min(right, x + Math.floor(stripWidth / 2) + 1);
    // Do not let the long vertical uprights count as horizontal support.
    let count = 0, n = 0;
    for (let xx = a; xx < b; xx++) {
      if (columns.some(c => Math.abs(c - xx) <= 4)) continue;
      n++;
      if (dark(xx, y - 1) || dark(xx, y) || dark(xx, y + 1)) count++;
    }
    return n < 3 ? 0 : count / n;
  }));
  const d = Math.max(4, Math.round(stripWidth * .72));

  const trace = (seed: number, anchor: number): DraftPoint[] | undefined => {
    const positions = new Int16Array(stations.length);
    positions[anchor] = seed;
    for (const direction of [-1, 1]) {
      let costs = new Float64Array(h).fill(-Infinity);
      costs[seed] = 0;
      const parents: { at: number; links: Int16Array }[] = [];
      for (let at = anchor + direction; at >= 0 && at < stations.length; at += direction) {
        const next = new Float64Array(h).fill(-Infinity), links = new Int16Array(h).fill(-1);
        const reach = Math.min(Math.floor(h * .16), d * Math.abs(at - anchor));
        for (let y = Math.max(0, seed - reach); y <= Math.min(h - 1, seed + reach); y++) {
          for (let py = Math.max(0, y - d); py <= Math.min(h - 1, y + d); py++) {
            const score = costs[py] - .026 * Math.abs(py - y)
              - .0015 * Math.abs(seed - y) + evidence[at][y];
            if (score > next[y]) { next[y] = score; links[y] = py; }
          }
        }
        costs = next;
        parents.push({ at, links });
      }
      let y = costs.indexOf(Math.max(...costs));
      for (const { at, links } of parents.reverse()) {
        if (y < 0) return;
        positions[at] = y; y = links[y];
      }
    }
    const supports = [...positions].map((y, at) => evidence[at][y]);
    if (supports.filter(value => value >= .44).length < stations.length * .77) return;
    for (let i = 0; i < columns.length - 1; i++) {
      const internal = stations.map((x, at) => ({ x, at }))
        .filter(p => p.x > columns[i] + 4 && p.x < columns[i + 1] - 4);
      if (internal.length < 1 || internal.filter(({ at }) => supports[at] >= .42).length < internal.length * .65) return;
    }
    return stations.map((x, i) => ({ x, y: positions[i] }));
  };

  const solutions: TableGrid[] = [];
  for (const anchor of seedIndices) {
    const seeds = peakGroups(evidence[anchor], .84, Math.max(5, Math.round(h * .009)));
    if (seeds.length > 34) continue;
    const accepted: DraftPoint[][] = [];
    for (const seed of seeds) {
      const row = trace(seed, anchor);
      if (!row) continue;
      if (accepted.some(other => other.filter((p, i) => Math.abs(p.y - row[i].y) <= 4).length >= row.length * .8)) continue;
      accepted.push(row);
    }
    if (accepted.length < 3 || accepted.length > 19 || (accepted.length - 1) * (columns.length - 1) > 54) continue;
    if (accepted[0][anchor].y > h * .11 || accepted.at(-1)![anchor].y < h * .88) continue;
    if (accepted.some((row, i) => i > 0 && row.some((p, j) => p.y - accepted[i - 1][j].y < Math.max(9, h * .018)))) continue;
    // A vertical rule that does not cross each row may be a merged cell or a
    // broken divider. Bound the local search to the width of the rule itself.
    const complete = columns.every(x => accepted.slice(0, -1).every((row, i) => {
      const top = interpolateRow(row, x), bottom = interpolateRow(accepted[i + 1], x);
      let count = 0, n = 0;
      for (let y = Math.ceil(top + (bottom - top) * .14); y < bottom - (bottom - top) * .14; y++) {
        n++;
        if ([x - 4, x - 3, x - 2, x - 1, x, x + 1, x + 2, x + 3, x + 4].some(xx => dark(xx, y))) count++;
      }
      return n > 0 && count >= n * .54;
    }));
    if (complete) solutions.push({ columns, rows: accepted });
  }
  // Require two anchor strips to agree; a single confident-looking trace can
  // follow a long equation bar rather than the printed grid.
  return solutions.find(grid => solutions.some(other => grid !== other && grid.rows.length === other.rows.length
    && grid.rows.every((row, i) => row.filter((p, j) => Math.abs(p.y - other.rows[i][j].y) <= Math.max(5, h * .012)).length > row.length * .76)));
}
