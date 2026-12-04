import { assertImage, sampleRgb } from './cropSampler';
const median = (a) => { const b = [...a].sort((x, y) => x - y); return (b[Math.floor((b.length - 1) / 2)] + b[Math.floor(b.length / 2)]) / 2; };
function positiveInt(n) { return Number.isSafeInteger(n) && n > 0; }
function validatePolicy(p) { if (!p || ![p.minAspect, p.maxThicknessRatio, p.maxCenterStep].every(n => Number.isFinite(n) && n >= 1) || !Number.isFinite(p.paddingRatio) || p.paddingRatio < 0 || p.paddingRatio > 2 || !Number.isSafeInteger(p.maxEndPadding) || p.maxEndPadding < 0 || p.maxEndPadding > 32 || !positiveInt(p.maxColumns) || !positiveInt(p.maxPairChecks))
    throw Error('STRIP_POLICY_INVALID'); }
function validateEvidence(e, w, h) { if (!e || typeof e.id !== 'string' || !e.id || !Number.isSafeInteger(e.left) || e.left < 0 || !Array.isArray(e.top) || !Array.isArray(e.bottom) || !e.top.length || e.top.length !== e.bottom.length || e.left + e.top.length > w || e.top.some((v, i) => !Number.isSafeInteger(v) || !Number.isSafeInteger(e.bottom[i]) || v < 0 || e.bottom[i] > h || e.bottom[i] <= v))
    throw Error('STRIP_EVIDENCE_INVALID'); }
function validatePlan(p) { if (!p || p.mapping !== 'piecewise-linear-strip-v1' || !positiveInt(p.mapWidth) || !positiveInt(p.mapHeight) || !Number.isSafeInteger(p.left) || p.left < 0 || !Array.isArray(p.top) || !Array.isArray(p.bottom) || p.top.length < 2 || p.top.length !== p.bottom.length || p.left + p.top.length - 1 > p.mapWidth || p.top.some((v, i) => !Number.isFinite(v) || !Number.isFinite(p.bottom[i]) || v < 0 || p.bottom[i] > p.mapHeight || p.bottom[i] <= v))
    throw Error('STRIP_PLAN_INVALID'); }
/** A strip is proposed only where the complete threshold component fits inside a
 * non-overlapping corridor. Adjacent accepted components impose midpoint fences.
 * This is not a glyph boundary, an upstream unclip, or a production line classifier.
 * All knots are in original detector coordinates; no destructive page warp. */
export function planCurvedStrips(items, w, h, p, signal) {
    validatePolicy(p);
    if (!positiveInt(w) || !positiveInt(h))
        throw Error('STRIP_MAP_INVALID');
    const ids = new Set();
    let columns = 0, checks = 0;
    for (const e of items) {
        validateEvidence(e, w, h);
        if (ids.has(e.id))
            throw Error('STRIP_DUPLICATE_ID');
        ids.add(e.id);
        columns += e.top.length;
        if (columns > p.maxColumns)
            throw Error('STRIP_COLUMN_BUDGET');
    }
    return items.map(e => {
        signal?.throwIfAborted();
        const n = e.top.length, thick = e.top.map((v, i) => e.bottom[i] - v), m = median(thick);
        if (n / m < p.minAspect)
            return { id: e.id, reason: 'not-horizontal-line' };
        if (thick.some(t => t > m * p.maxThicknessRatio) || e.top.some((v, i) => i > 0 && Math.abs((v + e.bottom[i] - e.top[i - 1] - e.bottom[i - 1]) / 2) > p.maxCenterStep))
            return { id: e.id, reason: 'irregular-band' };
        const pad = m * p.paddingRatio, margin = Math.min(p.maxEndPadding, Math.ceil(pad));
        const left = Math.max(0, e.left - margin), right = Math.min(w, e.left + n + margin);
        const rawTop = [], rawBottom = [], fenceTop = [], fenceBottom = [];
        for (let x = left; x < right; x++) {
            signal?.throwIfAborted();
            const i = Math.max(0, Math.min(n - 1, x - e.left)), a = e.top[i], b = e.bottom[i];
            let low = 0, high = h;
            for (const other of items) {
                if (++checks > p.maxPairChecks)
                    throw Error('STRIP_PAIR_BUDGET');
                if (other.id === e.id || x < other.left || x >= other.left + other.top.length)
                    continue;
                const j = x - other.left, c = other.top[j], d = other.bottom[j];
                if (d <= a)
                    low = Math.max(low, (d + a) / 2);
                else if (c >= b)
                    high = Math.min(high, (b + c) / 2);
                else
                    return { id: e.id, reason: 'neighbor-conflict' };
            }
            rawTop.push(a);
            rawBottom.push(b);
            fenceTop.push(low);
            fenceBottom.push(high);
        }
        const top = [], bottom = [];
        for (let j = 0; j <= right - left; j++) {
            const a = Math.max(0, j - 1), b = Math.min(right - left - 1, j);
            const needTop = Math.min(rawTop[a], rawTop[b]), needBottom = Math.max(rawBottom[a], rawBottom[b]), lo = Math.max(fenceTop[a], fenceTop[b]), hi = Math.min(fenceBottom[a], fenceBottom[b]);
            if (lo > needTop || hi < needBottom)
                return { id: e.id, reason: 'neighbor-conflict' };
            top.push(Math.max(lo, needTop - pad));
            bottom.push(Math.min(hi, needBottom + pad));
        }
        const plan = { id: e.id, mapWidth: w, mapHeight: h, left, top, bottom, mapping: 'piecewise-linear-strip-v1' };
        validatePlan(plan);
        return { id: e.id, plan };
    });
}
function band(p, mapX) { const x = mapX - p.left, i = Math.min(p.top.length - 2, Math.max(0, Math.floor(x))), t = x - i; return [p.top[i] + (p.top[i + 1] - p.top[i]) * t, p.bottom[i] + (p.bottom[i + 1] - p.bottom[i]) * t]; }
function dimensions(c) { if (![c.width, c.height, c.rasterWidth, c.rasterHeight].every(positiveInt))
    throw Error('STRIP_DIMENSIONS_INVALID'); }
function forward(c, x, y) { const p = c.plan, mx = p.left + x * (p.top.length - 1) / c.width, [a, b] = band(p, mx); return [mx * c.rasterWidth / p.mapWidth, (a + (b - a) * y / c.height) * c.rasterHeight / p.mapHeight]; }
export function stripToRaster(c, point) { validatePlan(c.plan); dimensions(c); const [x, y] = point; if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > c.width || y < 0 || y > c.height)
    throw Error('STRIP_POINT_OUTSIDE'); return forward(c, x, y); }
export function rasterToStrip(c, point) { validatePlan(c.plan); dimensions(c); const p = c.plan, [x, y] = point, mx = x * p.mapWidth / c.rasterWidth, my = y * p.mapHeight / c.rasterHeight; const eps = 1e-8; if (!Number.isFinite(mx) || !Number.isFinite(my) || mx < p.left - eps || mx > p.left + p.top.length - 1 + eps)
    throw Error('STRIP_POINT_OUTSIDE'); const bx = Math.max(p.left, Math.min(p.left + p.top.length - 1, mx)), [a, b] = band(p, bx); if (my < a - eps || my > b + eps)
    throw Error('STRIP_POINT_OUTSIDE'); return [(bx - p.left) * c.width / (p.top.length - 1), Math.max(0, Math.min(1, (my - a) / (b - a))) * c.height]; }
/** Aspect from median strip thickness, not the enclosing rigid rectangle. */
export function stripDimensions(p, rasterWidth, rasterHeight, height, minWidth, maxWidth) { validatePlan(p); if (![rasterWidth, rasterHeight, height, minWidth, maxWidth].every(positiveInt) || minWidth > maxWidth)
    throw Error('STRIP_DIMENSIONS_INVALID'); const physicalWidth = (p.top.length - 1) * rasterWidth / p.mapWidth, physicalHeight = median(p.top.map((t, i) => p.bottom[i] - t)) * rasterHeight / p.mapHeight, width = Math.ceil(height * physicalWidth / physicalHeight); if (!positiveInt(width) || width < minWidth || width > maxWidth)
    throw Error('STRIP_WIDTH_UNQUALIFIED'); return { width, height }; }
/** Diagnostic crop only. The nonlinear mapping cannot be represented by RectifiedCrop.cropToRaster. */
export function rectifyStrip(image, p, width, height, maxPixels, signal) { assertImage(image); validatePlan(p); if (!positiveInt(width) || !positiveInt(height) || !positiveInt(maxPixels) || !Number.isSafeInteger(width * height) || width * height > maxPixels)
    throw Error('STRIP_CROP_BUDGET'); const c = { plan: structuredClone(p), width, height, rasterWidth: image.width, rasterHeight: image.height, rgba: new Uint8ClampedArray(width * height * 4) }; for (let y = 0; y < height; y++) {
    signal?.throwIfAborted();
    for (let x = 0; x < width; x++) {
        const [sx, sy] = forward(c, x + .5, y + .5), k = (y * width + x) * 4;
        c.rgba.set(sampleRgb(image, sx, sy), k);
        c.rgba[k + 3] = 255;
    }
} return c; }
/** Exact piecewise-linear corridor boundary, including every interior knot. */
export function stripPolygon(c, a, b) { validatePlan(c.plan); dimensions(c); if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > c.width || a >= b)
    throw Error('STRIP_INTERVAL_INVALID'); const xs = [a]; for (let i = 1; i < c.plan.top.length - 1; i++) {
    const x = i * c.width / (c.plan.top.length - 1);
    if (x > a + 1e-9 && x < b - 1e-9)
        xs.push(x);
} xs.push(b); return [...xs.map(x => forward(c, x, 0)), ...xs.reverse().map(x => forward(c, x, c.height))]; }
