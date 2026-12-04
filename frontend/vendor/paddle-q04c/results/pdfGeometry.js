import { applyAffine, bounds } from '../geometry/homography';
const fail = (message) => { throw Error(message); };
export function rectCorners(r) {
    if (![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0)
        fail('PDF_RECT_INVALID');
    return [[r.x, r.y], [r.x + r.width, r.y], [r.x + r.width, r.y + r.height], [r.x, r.y + r.height]];
}
export function exactAffine(a) {
    if (!Array.isArray(a) || a.length !== 6 || !a.every(Number.isFinite))
        fail('PDF_TRANSFORM_INVALID');
    applyAffine(a, [0, 0]);
}
const inRect = (p, r, tol) => p[0] >= r.x - tol && p[0] <= r.x + r.width + tol && p[1] >= r.y - tol && p[1] <= r.y + r.height + tol;
export function displayRect(g, r) { return bounds(rectCorners(r).map(p => applyAffine(g.viewportTransform, p))); }
export function rasterPdfQuad(p, q) { return q.map(v => applyAffine(p.pixelToPdf, v)); }
/** PDF.js orthogonal viewport only; raster edges must cover the declared full page or ROI. */
export function validatePageGeometry(p, g) {
    if (!Number.isFinite(g.width) || !Number.isFinite(g.height) || g.width <= 0 || g.height <= 0 || ![p.rasterWidth, p.rasterHeight].every(n => Number.isSafeInteger(n) && n > 0))
        fail('PDF_PAGE_DIMENSIONS');
    exactAffine(p.pixelToPdf);
    exactAffine(g.viewportTransform);
    const [a, b, c, d] = g.viewportTransform, eps = 1e-8;
    if (!((Math.abs(b) < eps && Math.abs(c) < eps) || (Math.abs(a) < eps && Math.abs(d) < eps)))
        fail('PDF_VIEWPORT_NOT_ORTHOGONAL');
    const full = { x: 0, y: 0, width: g.width, height: g.height };
    const target = g.region ? displayRect(g, g.region) : full;
    if (rectCorners(target).some(v => !inRect(v, full, 1e-6)))
        fail('PDF_REGION_OUTSIDE_PAGE');
    const q = rasterPdfQuad(p, [[0, 0], [p.rasterWidth, 0], [p.rasterWidth, p.rasterHeight], [0, p.rasterHeight]]).map(v => applyAffine(g.viewportTransform, v));
    // The input raster is expected to be in display orientation. Allow one pixel of raster rounding, not arbitrary clipping.
    const [tl, tr, br, bl] = q;
    const sx = (tr[0] - tl[0]) / p.rasterWidth, sy = (bl[1] - tl[1]) / p.rasterHeight;
    if (sx <= 0 || sy <= 0 || Math.abs(tr[1] - tl[1]) > eps || Math.abs(bl[0] - tl[0]) > eps || Math.abs(br[0] - tr[0]) > eps || Math.abs(br[1] - bl[1]) > eps)
        fail('PDF_RASTER_ORIENTATION');
    // Require origin and far edge to match the admitted scope, within a rounding pixel.
    const tolX = sx + 1e-6, tolY = sy + 1e-6;
    if (Math.abs(tl[0] - target.x) > tolX || Math.abs(tl[1] - target.y) > tolY || Math.abs(br[0] - target.x - target.width) > tolX || Math.abs(br[1] - target.y - target.height) > tolY)
        fail('PDF_RASTER_SCOPE_MISMATCH');
}
export function validatePdfBox(g, r) {
    const full = { x: 0, y: 0, width: g.width, height: g.height };
    const target = g.region ? displayRect(g, g.region) : full;
    if (rectCorners(r).map(p => applyAffine(g.viewportTransform, p)).some(p => !inRect(p, target, 1e-5)))
        fail('PDF_BOX_OUTSIDE_SCOPE');
}
export function quadContains(outer, inner) {
    return inner.every(p => { const signs = outer.map((a, i) => { const b = outer[(i + 1) % 4]; return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]); }); return signs.every(n => n >= -1e-6) || signs.every(n => n <= 1e-6); });
}
