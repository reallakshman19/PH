import { quadOverlap } from './polygonOverlap';
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export function convexHull(points) { const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]); const half = (p) => { const h = []; for (const q of p) {
    if (h.length && q[0] === h.at(-1)[0] && q[1] === h.at(-1)[1])
        continue;
    while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0)
        h.pop();
    h.push(q);
} return h; }; const a = half(sorted), b = half(sorted.reverse()); return [...a.slice(0, -1), ...b.slice(0, -1)]; }
/** Minimum-area rectangle by exhaustive edge orientations; bounded hull (not claimed upstream DB parity). */
export function minimumRect(hull, maxVertices) {
    if (hull.length < 3 || hull.length > maxVertices)
        throw Error('DB_HULL_BUDGET_OR_DEGENERATE');
    let best;
    let area = Infinity;
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!len)
            continue;
        const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const [x, y] of hull) {
            const u = x * ux + y * uy, v = -x * uy + y * ux;
            u0 = Math.min(u0, u);
            u1 = Math.max(u1, u);
            v0 = Math.min(v0, v);
            v1 = Math.max(v1, v);
        }
        const w = u1 - u0, h = v1 - v0;
        if (w * h < area) {
            area = w * h;
            const p = (u, v) => [u * ux - v * uy, u * uy + v * ux];
            best = { quad: [p(u0, v0), p(u1, v0), p(u1, v1), p(u0, v1)], width: w, height: h };
        }
    }
    if (!best || area <= 0)
        throw Error('DB_RECT_DEGENERATE');
    return best;
}
/** Stable long-axis crop order, left-to-right for near-horizontal and top-to-bottom for vertical. */
export function orderTextQuad(q) { const l = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]); let i = l(q[0], q[1]) >= l(q[1], q[2]) ? 0 : 1; const a = q[i], b = q[(i + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1]; if (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy < 0)
    i += 2; return [q[i % 4], q[(i + 1) % 4], q[(i + 2) % 4], q[(i + 3) % 4]]; }
/** Pixel-cell outer contour mask: 8-connected foreground, 4-connected exterior.
 * Include enclosed holes (even subthreshold probabilities) in the score. Do not
 * score the enclosing convex hull/rectangle or just threshold-selected pixels.
 * Component membership comes from the existing flood fill, not adjacent text.
 * This is a discrete contour candidate, not claimed OpenCV/Paddle parity.
 */
function contourScore(map, component, count, left, top, width, height, signal) {
    const size = width * height, mask = new Uint8Array(size), exterior = new Int32Array(size);
    for (let i = 0; i < count; i++) {
        if (i % 1024 === 0)
            signal?.throwIfAborted();
        const k = component[i];
        mask[(Math.floor(k / map.width) - top) * width + k % map.width - left] = 1;
    }
    let head = 0, tail = 0;
    const visit = (i) => { if (mask[i] === 0) {
        mask[i] = 2;
        exterior[tail++] = i;
    } };
    for (let x = 0; x < width; x++) {
        visit(x);
        visit((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
        visit(y * width);
        visit(y * width + width - 1);
    }
    while (head < tail) {
        if (head % 1024 === 0)
            signal?.throwIfAborted();
        const k = exterior[head++], x = k % width, y = Math.floor(k / width);
        if (x > 0)
            visit(k - 1);
        if (x + 1 < width)
            visit(k + 1);
        if (y > 0)
            visit(k - width);
        if (y + 1 < height)
            visit(k + width);
    }
    let sum = 0, n = 0;
    for (let y = 0; y < height; y++) {
        signal?.throwIfAborted();
        for (let x = 0; x < width; x++)
            if (mask[y * width + x] !== 2) {
                sum += map.data[(top + y) * map.width + left + x];
                n++;
            }
    }
    return n ? sum / n : 0;
}
/** Rectangular outward offset. This is a bounded reference candidate, not Vatti contour parity. */
function expand(q, w, h, ratio) { const d = w * h * ratio / (2 * (w + h)), ux = (q[1][0] - q[0][0]) / w, uy = (q[1][1] - q[0][1]) / w, vx = (q[3][0] - q[0][0]) / h, vy = (q[3][1] - q[0][1]) / h; return q.map(([x, y], i) => { const a = i === 0 || i === 3 ? -d : d, b = i < 2 ? -d : d; return [x + a * ux + b * vx, y + a * uy + b * vy]; }); }
export function decodeDbMap(map, p, signal, observe) {
    const { width: w, height: h, data } = map;
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0 || w * h > p.maxPixels || data.length !== w * h || !data.every(n => Number.isFinite(n) && n >= 0 && n <= 1))
        throw Error('DB_MAP_INVALID');
    if (![p.maxPixels, p.maxComponents, p.maxHullVertices, p.maxBoundaryPoints, p.maxDetections].every(n => Number.isSafeInteger(n) && n > 0) || ![p.threshold, p.boxThreshold].every(n => Number.isFinite(n) && n > 0 && n <= 1) || !Number.isFinite(p.unclipRatio) || p.unclipRatio < 0 || !Number.isFinite(p.minSide) || p.minSide <= 0)
        throw Error('DB_POLICY_INVALID');
    const seen = new Uint8Array(w * h), queue = new Int32Array(w * h), out = [];
    let components = 0, scoreBudget = 0;
    for (let k = 0; k < data.length; k++) {
        if (k % w === 0)
            signal?.throwIfAborted();
        if (seen[k] || data[k] < p.threshold)
            continue;
        if (++components > p.maxComponents)
            throw Error('DB_COMPONENT_BUDGET');
        let head = 0, tail = 1;
        queue[0] = k;
        seen[k] = 1;
        const edges = [];
        let left = w, top = h, right = -1, bottom = -1;
        while (head < tail) {
            if (head % 1024 === 0)
                signal?.throwIfAborted();
            const j = queue[head++], x = j % w, y = Math.floor(j / w);
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            let boundary = false;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy)
                        continue;
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || nx >= w || ny < 0 || ny >= h) {
                        boundary = true;
                        continue;
                    }
                    const n = ny * w + nx;
                    if (data[n] < p.threshold) {
                        boundary = true;
                        continue;
                    }
                    if (!seen[n]) {
                        seen[n] = 1;
                        queue[tail++] = n;
                    }
                }
            if (boundary) {
                if (edges.length + 4 > p.maxBoundaryPoints)
                    throw Error('DB_BOUNDARY_BUDGET');
                edges.push([x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]);
            }
        }
        const hull = convexHull(edges);
        if (hull.length < 3)
            continue;
        const rect = minimumRect(hull, p.maxHullVertices);
        if (Math.min(rect.width, rect.height) < p.minSide)
            continue;
        const bw = right - left + 1, bh = bottom - top + 1;
        scoreBudget += bw * bh;
        if (scoreBudget > p.maxPixels * 8)
            throw Error('DB_SCORE_BUDGET');
        const s = contourScore(map, queue, tail, left, top, bw, bh, signal);
        if (s < p.boxThreshold)
            continue;
        const expanded = expand(rect.quad, rect.width, rect.height, p.unclipRatio);
        // Clip expansion by reducing it uniformly around the rectangle centre, preserving convexity.
        const cx = expanded.reduce((a, b) => a + b[0], 0) / 4, cy = expanded.reduce((a, b) => a + b[1], 0) / 4;
        let scale = 1;
        for (const [x, y] of expanded) {
            if (x < 0)
                scale = Math.min(scale, cx / (cx - x));
            if (x > w)
                scale = Math.min(scale, (w - cx) / (x - cx));
            if (y < 0)
                scale = Math.min(scale, cy / (cy - y));
            if (y > h)
                scale = Math.min(scale, (h - cy) / (y - cy));
        }
        if (scale <= 0)
            continue;
        const quad = orderTextQuad(expanded.map(([x, y]) => [Math.max(0, Math.min(w, cx + (x - cx) * scale)), Math.max(0, Math.min(h, cy + (y - cy) * scale))]));
        const id = `db-${components}`;
        out.push({ id, quad, score: s });
        if (out.length > p.maxDetections)
            throw Error('DB_DETECTION_BUDGET');
        if (observe) {
            const tops = Array(bw).fill(Infinity), bottoms = Array(bw).fill(-Infinity);
            for (let i = 0; i < tail; i++) {
                if (i % 1024 === 0)
                    signal?.throwIfAborted();
                const j = queue[i], x = j % w - left, y = Math.floor(j / w);
                tops[x] = Math.min(tops[x], y);
                bottoms[x] = Math.max(bottoms[x], y + 1);
            }
            if (tops.some((v, i) => !Number.isFinite(v) || !Number.isFinite(bottoms[i])))
                throw Error('DB_COLUMN_EVIDENCE_INVALID');
            observe({ id, left, top: tops, bottom: bottoms });
        }
    }
    return out;
}
/** Only use across passes whose coordinate provenance has already been unified. */
export function mergeDetections(items, iou, containment, maxCandidates) { if (![iou, containment].every(n => Number.isFinite(n) && n > 0 && n <= 1) || !Number.isSafeInteger(maxCandidates) || maxCandidates <= 0 || items.length > maxCandidates)
    throw Error('DB_MERGE_POLICY'); const out = []; for (const d of [...items].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))) {
    if (!out.some(k => { const r = quadOverlap(d.quad, k.quad); return r.iou >= iou || r.containment >= containment; }))
        out.push(d);
} return out; }
