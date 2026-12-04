const finite = (a) => a.every(Number.isFinite);
export function project(m, p) {
    if (!finite(m) || !finite(p))
        throw new Error('GEOMETRY_NONFINITE');
    const [x, y] = p;
    const w = m[6] * x + m[7] * y + m[8];
    if (!Number.isFinite(w) || Math.abs(w) < 1e-12)
        throw new Error('GEOMETRY_PROJECTIVE_POLE');
    const q = [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
    if (!finite(q))
        throw new Error('GEOMETRY_NONFINITE');
    return q;
}
function solve(a) {
    const n = a.length;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let j = i + 1; j < n; j++)
            if (Math.abs(a[j][i]) > Math.abs(a[p][i]))
                p = j;
        if (Math.abs(a[p][i]) < 1e-12)
            throw new Error('GEOMETRY_DEGENERATE');
        [a[i], a[p]] = [a[p], a[i]];
        const v = a[i][i];
        for (let k = i; k <= n; k++)
            a[i][k] /= v;
        for (let j = 0; j < n; j++)
            if (j !== i) {
                const f = a[j][i];
                for (let k = i; k <= n; k++)
                    a[j][k] -= f * a[i][k];
            }
    }
    return a.map(r => r[n]);
}
function validateQuad(q) {
    if (q.length !== 4 || q.some(p => p.length !== 2 || !finite(p)))
        throw new Error('GEOMETRY_NONFINITE');
    const turns = q.map((a, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); });
    if (turns.some(t => !Number.isFinite(t) || Math.abs(t) < 1e-9) || turns.some(t => Math.sign(t) !== Math.sign(turns[0])))
        throw new Error('GEOMETRY_DEGENERATE');
}
function normalize(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const mean = q.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / 4;
    const k = Math.SQRT2 / mean;
    if (!Number.isFinite(k) || k <= 0)
        throw new Error('GEOMETRY_DEGENERATE');
    const matrix = [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
    const inverse = [1 / k, 0, cx, 0, 1 / k, cy, 0, 0, 1];
    return { points: q.map(p => project(matrix, p)), matrix, inverse };
}
export function multiply(a, b) {
    return Array.from({ length: 9 }, (_, i) => { const r = Math.floor(i / 3), c = i % 3; return a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; });
}
/** Ordered, convex quads; normalization improves numerical conditioning. */
export function homography(from, to) {
    validateQuad(from);
    validateQuad(to);
    const s = normalize(from), d = normalize(to), rows = [];
    for (let i = 0; i < 4; i++) {
        const [x, y] = s.points[i], [u, v] = d.points[i];
        rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    const h = [...solve(rows), 1];
    const m = multiply(d.inverse, multiply(h, s.matrix));
    if (!finite(m))
        throw new Error('GEOMETRY_NONFINITE');
    const signs = from.map(([x, y]) => Math.sign(m[6] * x + m[7] * y + m[8]));
    if (signs.some(v => !v || v !== signs[0]))
        throw new Error('GEOMETRY_PROJECTIVE_POLE');
    for (let i = 0; i < 4; i++) {
        const p = project(m, from[i]);
        if (Math.hypot(p[0] - to[i][0], p[1] - to[i][1]) > 1e-5 * Math.max(1, Math.abs(to[i][0]), Math.abs(to[i][1])))
            throw new Error('GEOMETRY_UNSTABLE');
    }
    return m;
}
export function applyAffine(m, p) {
    if (!finite(m) || !finite(p) || Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-15)
        throw new Error('GEOMETRY_INVALID_AFFINE');
    const q = [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
    if (!finite(q))
        throw new Error('GEOMETRY_NONFINITE');
    return q;
}
export function bounds(points) {
    if (!points.length || points.some(p => !finite(p)))
        throw new Error('GEOMETRY_NONFINITE');
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys), width = Math.max(...xs) - x, height = Math.max(...ys) - y;
    if (!finite([x, y, width, height]) || width <= 0 || height <= 0)
        throw new Error('GEOMETRY_DEGENERATE');
    return { x, y, width, height };
}
/** No clipping: source PDF user space can contain nonzero/negative crop origins. */
export function cropRectToPdf(rect, cropToRaster, rasterToPdf) {
    const { x, y, width: w, height: h } = rect;
    if (!finite([x, y, w, h]) || w <= 0 || h <= 0)
        throw new Error('GEOMETRY_DEGENERATE');
    const q = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    return bounds(q.map(p => applyAffine(rasterToPdf, project(cropToRaster, p))));
}
