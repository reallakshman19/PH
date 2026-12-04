import { homography } from '../geometry/homography';
function signedArea(p) {
    // Translate to first vertex to reduce cancellation for large source offsets.
    if (p.length < 3)
        return 0;
    const [x, y] = p[0];
    let a = 0;
    for (let i = 1; i + 1 < p.length; i++)
        a += (p[i][0] - x) * (p[i + 1][1] - y) - (p[i][1] - y) * (p[i + 1][0] - x);
    return a / 2;
}
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
/** Convex quadrilateral clipping: no AABB-only deduplication. */
export function quadOverlap(a, b) {
    homography(a, a);
    homography(b, b);
    let poly = [...a];
    const orientation = Math.sign(signedArea(b));
    for (let i = 0; i < 4 && poly.length; i++) {
        const v = b[i], w = b[(i + 1) % 4], input = poly;
        poly = [];
        for (let j = 0; j < input.length; j++) {
            const p = input[j], q = input[(j + 1) % input.length], dp = orientation * cross(v, w, p), dq = orientation * cross(v, w, q);
            const pin = dp >= 0, qin = dq >= 0;
            if (pin !== qin) {
                const t = dp / (dp - dq);
                poly.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
            if (qin)
                poly.push(q);
        }
    }
    const aa = Math.abs(signedArea(a)), ba = Math.abs(signedArea(b));
    const intersection = Math.min(aa, ba, Math.abs(signedArea(poly)));
    if (![aa, ba, intersection].every(Number.isFinite) || aa <= 0 || ba <= 0)
        throw new Error('POLYGON_INVALID_AREA');
    return { intersection, iou: intersection / (aa + ba - intersection), containment: intersection / Math.min(aa, ba) };
}
