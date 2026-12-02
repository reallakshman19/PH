import { visitOcrInkComponents } from './ocrInkComponents';

export interface PhotoRect { left: number; top: number; width: number; height: number }
export interface PhotoRegion extends PhotoRect { mode: '3' | '11'; group?: number }
export interface PhotoMesh { width: number; height: number; x: number[]; y: number[]; offsets: number[] }

/** Fit independent local baselines, integrating their slopes from the page center.
 * Analyze glyph shapes, not photos, shadows, or ruling connected to the page edge. */
export function estimatePhotoMesh(gray: Uint8Array, width: number, height: number): PhotoMesh | null {
  if (width < 100 || height < 100 || gray.length !== width * height) return null;
  const sample = new Uint8Array(gray.length);
  for (let y = Math.floor(height * .09); y < height * .94; y++) {
    for (let x = Math.floor(width * .035); x < width * .965; x++) {
      sample[y * width + x] = gray[y * width + x] < 116 ? 1 : 0;
    }
  }
  const points: number[] = [];
  visitOcrInkComponents(sample, width, height, (b, pixels, n) => {
    if (n < 6 || b.right - b.left < 2 || b.right - b.left > 26
      || b.bottom - b.top < 3 || b.bottom - b.top > 20) return;
    for (let i = 0; i < n; i += 2) points.push(pixels[i]);
  });
  if (points.length < 500) return null;
  const x = Array.from({ length: 8 }, (_, i) => width * (.07 + i * .86 / 7));
  const y = Array.from({ length: 10 }, (_, i) => height * (.13 + i * .74 / 9));
  const slopes: number[] = [];
  const support: number[] = [];
  const counts = new Uint32Array(height);
  for (const cy of y) for (const cx of x) {
    const u: number[] = [];
    const v: number[] = [];
    for (const p of points) {
      const dx = p % width - cx, dy = Math.floor(p / width) - cy;
      if (Math.abs(dx) < width * .105 && Math.abs(dy) < height * .083) { u.push(dx); v.push(dy); }
    }
    const score = (slope: number) => {
      counts.fill(0);
      for (let i = 0; i < u.length; i++) counts[Math.round(v[i] - u[i] * slope + height / 2)]++;
      let total = 0;
      for (let i = 1; i < height - 1; i++) total += (counts[i - 1] + counts[i] + counts[i + 1]) ** 2;
      return total;
    };
    let slope = 0, gain = 0;
    if (u.length >= 95) {
      const base = score(0);
      let best = base;
      for (let i = -21; i <= 21; i++) {
        const value = score(i * .025);
        if (value > best) { best = value; slope = i * .025; }
      }
      gain = best / base;
    }
    slopes.push(gain >= 1.16 ? slope : 0);
    support.push(gain >= 1.16 && Math.abs(slope) >= .05 ? 1 : 0);
  }
  // One steep cell can be art or noise. Require corroboration along the page.
  if (!support.some((v, i) => {
    const next = i + x.length, last = next + x.length;
    return v && support[next] && support[last] && slopes[i] * slopes[next] > 0 && slopes[i] * slopes[last] > 0;
  })) return null;
  const smooth = (row: number, col: number) => {
    let total = 0, mass = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const weight = (i ? .3 : 1) * (j ? .16 : 1);
      total += weight * slopes[Math.min(y.length - 1, Math.max(0, row + j)) * x.length
        + Math.min(x.length - 1, Math.max(0, col + i))];
      mass += weight;
    }
    return total / mass;
  };
  const offsets: number[] = [];
  for (let row = 0; row < y.length; row++) {
    const integral = [0];
    for (let col = 1; col < x.length; col++) integral.push(integral[col - 1]
      + (x[col] - x[col - 1]) * (smooth(row, col - 1) + smooth(row, col)) / 2);
    for (const value of integral) offsets.push(Math.max(-height * .055,
      Math.min(height * .055, value - integral[Math.floor(x.length / 2)])));
  }
  // Preserve page edges. With this derivative bound y + offset(x,y) stays increasing.
  const ys = [0, ...y, height];
  const out = [...x.map(() => 0), ...offsets, ...x.map(() => 0)];
  for (let j = 1; j < ys.length; j++) for (let i = 0; i < x.length; i++) {
    if (Math.abs(out[j * x.length + i] - out[(j - 1) * x.length + i]) > .53 * (ys[j] - ys[j - 1])) return null;
  }
  return out.some(value => Math.abs(value) >= 4) ? { x, y: ys, offsets: out, width, height } : null;
}

export function photoInterpolation(axis: number[], value: number): [number, number] {
  let i = 0;
  while (i < axis.length - 2 && value > axis[i + 1]) i++;
  return [i, Math.max(0, Math.min(1, (value - axis[i]) / (axis[i + 1] - axis[i])))];
}

export function photoSourceY(mesh: PhotoMesh, x: number, y: number): number {
  const [i, a] = photoInterpolation(mesh.x, x);
  const [j, b] = photoInterpolation(mesh.y, y);
  const k = j * mesh.x.length + i, m = k + mesh.x.length;
  return y + (mesh.offsets[k] * (1 - a) + mesh.offsets[k + 1] * a) * (1 - b)
    + (mesh.offsets[m] * (1 - a) + mesh.offsets[m + 1] * a) * b;
}

export function mapPhotoRectToSource(rect: PhotoRect, mesh: PhotoMesh, width: number, height: number): PhotoRect {
  const sx = mesh.width / width, sy = mesh.height / height;
  const left = rect.left * sx, right = (rect.left + rect.width) * sx;
  const top = rect.top * sy, bottom = (rect.top + rect.height) * sy;
  const xs = [left, right, ...mesh.x.filter(x => x > left && x < right)];
  const minY = Math.max(0, Math.min(...xs.map(x => photoSourceY(mesh, x, top))) / sy);
  const maxY = Math.min(height, Math.max(...xs.map(x => photoSourceY(mesh, x, bottom))) / sy);
  return { left: rect.left, top: minY, width: rect.width, height: maxY - minY };
}

interface TableStrips { top: number; bottom: number; xs: number[] }

export function findPhotoTableStrips(gray: Uint8Array, width: number, height: number): TableStrips | null {
  let best: TableStrips | null = null;
  let largest = 0;
  for (const threshold of [154, 175, 195]) {
    const mask = new Uint8Array(gray.length);
    for (let y = 3; y < height - 3; y++) for (let x = 3; x < width - 3; x++) {
      if (gray[y * width + x] < threshold) mask[y * width + x] = 1;
    }
    visitOcrInkComponents(mask, width, height, (b, points, size) => {
      const w = b.right - b.left, h = b.bottom - b.top, area = w * h;
      if (w < .32 * width || h < .12 * height || h > .84 * height || area <= largest
        || size < .004 * area || size > .065 * area) return;
      const projection = new Uint32Array(w);
      for (let i = 0; i < size; i++) projection[points[i] % width - b.left]++;
      const radius = Math.max(2, Math.round(w * .012));
      const xs: number[] = [];
      let strong = -Infinity, max = 0;
      for (let x = 0; x < w; x++) {
        let count = 0;
        for (let k = Math.max(0, x - radius); k <= Math.min(w - 1, x + radius); k++) count += projection[k];
        if (count < .41 * h) continue;
        if (x - strong > Math.max(7, .05 * w)) { xs.push(x + b.left); max = 0; }
        if (projection[x] > max) { max = projection[x]; xs[xs.length - 1] = x + b.left; }
        strong = x;
      }
      if (xs.length < 3 || xs.length > 6
        || xs[0] > b.left + .12 * w || xs.at(-1)! < b.right - .12 * w
        || xs.some((x, i) => i > 0 && x - xs[i - 1] < .07 * w)) return;
      best = { top: b.top, bottom: b.bottom, xs }; largest = area;
    });
  }
  return best;
}

/** No arbitrary slicing across text. Require a ruled grid or an actual wide, empty gutter.
 * Rectangles partition the page; the outside of a detected table is still read. */
export function planPhotoRegions(gray: Uint8Array, width: number, height: number): PhotoRegion[] {
  const full = { left: 0, top: 0, width, height, mode: '3' as const };
  if (width < 100 || height < 100 || gray.length !== width * height) return [full];
  const table = findPhotoTableStrips(gray, width, height);
  if (table) {
    const { top, bottom, xs } = table;
    const cuts = [0, ...xs.filter((x, i) => (i > 0 && i < xs.length - 1)
      || (i === 0 && x >= .065 * width) || (i === xs.length - 1 && x < .935 * width)), width];
    return [
      ...(top > 0 ? [{ left: 0, top: 0, width, height: top, mode: '3' as const }] : []),
      ...cuts.slice(0, -1).map((left, i) => ({
        left, top, width: cuts[i + 1] - left, height: bottom - top, mode: '11' as const, group: 1,
      })),
      ...(bottom < height ? [{ left: 0, top: bottom, width, height: height - bottom, mode: '3' as const }] : []),
    ];
  }
  const rowStart = Math.round(height * .13), rowEnd = Math.round(height * .88);
  const col = new Uint32Array(width);
  for (let x = 0; x < width; x++) for (let y = rowStart; y < rowEnd; y++) {
    if (gray[y * width + x] < 140) col[x]++;
  }
  let start = -1, gutter: [number, number] | undefined;
  for (let x = Math.round(.24 * width); x <= Math.round(.76 * width); x++) {
    if (col[x] <= 1 && start < 0) start = x;
    if (col[x] > 1 && start >= 0) {
      if (!gutter || x - start > gutter[1] - gutter[0]) gutter = [start, x];
      start = -1;
    }
  }
  if (gutter && gutter[1] - gutter[0] >= .037 * width
    && col.slice(Math.floor(width * .10), gutter[0]).some(n => n > .07 * height)
    && col.slice(gutter[1], Math.ceil(width * .90)).some(n => n > .07 * height)) {
    const split = Math.round((gutter[0] + gutter[1]) / 2);
    // The same gutter must be free outside the central analysis area too. A
    // spanning heading is evidence to leave the page with the default layout.
    for (let y = 0; y < height; y++) {
      if (gray[y * width + split] < 140) return [full];
    }
    return [{ ...full, width: split, mode: '3' }, { ...full, left: split, width: width - split, mode: '3' }];
  }
  return [full];
}
