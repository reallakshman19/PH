import { normalizeIllumination } from '../enhancement/illumination';
import { runRasterPipeline } from './pipelineController';
import { rectQuad } from '../geometry/cropSampler';
import { detectText } from '../detection/dbDetector';
import { recognizeText } from '../recognition/textRecognizer';
import { stripPolygon } from '../geometry/curvedStrip';
import { bounds, homography, project } from '../geometry/homography';
/** Browser worker image decoder. The caller must enforce encoded size before decode; dimensions checked again after decode. */
export const decodeRasterImage = async (page, ctx) => {
    ctx.checkpoint();
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(page.imageBytes)]));
    try {
        ctx.checkpoint();
        if (bitmap.width !== page.rasterWidth || bitmap.height !== page.rasterHeight)
            throw Error('RASTER_DIMENSIONS_MISMATCH');
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context)
            throw Error('RASTER_CANVAS_UNAVAILABLE');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0);
        const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
        ctx.checkpoint();
        return { width: bitmap.width, height: bitmap.height, rgba, pixelToPdf: page.pixelToPdf };
    }
    finally {
        bitmap.close();
    }
};
/** Validate geometric consistency of estimated CTC intervals, not glyph-accurate locations.
 * The raw worker boundary must reject detached/forged geometry before canonical assembly.
 * Normalize to source-line coordinates so rotated and perspective quads are not reduced to AABBs.
 */
const GEOMETRY_EPS = 1e-6;
const near = (a, b) => Math.abs(a - b) <= GEOMETRY_EPS;
const unit = [[0, 0], [1, 0], [1, 1], [0, 1]];
function sameQuad(a, b) { return a.every((p, i) => near(p[0], b[i][0]) && near(p[1], b[i][1])); }
function lineGeometryError() { throw Error('RAW_LINE_GEOMETRY_MISMATCH'); }
function validateFrameIntervals(line, interval) {
    let frames, direction;
    for (const t of line.tokens) {
        const { a, b, reverse } = interval(t);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a < -GEOMETRY_EPS || b > 1 + GEOMETRY_EPS || b <= a)
            lineGeometryError();
        if (direction !== undefined && direction !== reverse)
            lineGeometryError();
        direction = reverse;
        const span = t.endFrameExclusive - t.startFrame;
        const n = span / (b - a);
        if (frames === undefined) {
            frames = Math.round(n);
            if (!Number.isSafeInteger(frames) || frames <= 0)
                lineGeometryError();
        }
        if (t.endFrameExclusive > frames || !near(a, t.startFrame / frames) || !near(b, t.endFrameExclusive / frames))
            lineGeometryError();
    }
}
function validatePlanarOwnership(line, d) {
    if (!sameQuad(line.rasterQuad, d.quad))
        lineGeometryError();
    const toUnit = homography(d.quad, unit);
    validateFrameIntervals(line, t => {
        if (t.stripReversed !== undefined)
            lineGeometryError();
        const q = t.rasterQuad.map(p => project(toUnit, p));
        const reverse = near(q[0][1], 1);
        const r = q.map(([x, y]) => reverse ? [1 - x, 1 - y] : [x, y]);
        const a = r[0][0], b = r[1][0];
        if (!near(r[0][1], 0) || !near(r[1][1], 0) || !near(r[2][1], 1) || !near(r[3][1], 1) || !near(r[2][0], b) || !near(r[3][0], a))
            lineGeometryError();
        return { a, b, reverse };
    });
}
/** Validate raw evidence at both worker and host boundaries; not a canonical PDF validator. */
export function validateNeuralEvidence(result, page) {
    if (!result || result.documentFingerprint !== page.documentFingerprint || result.pageIndex !== page.pageIndex || result.rasterWidth !== page.rasterWidth || result.rasterHeight !== page.rasterHeight || !Array.isArray(result.pixelToPdf) || result.pixelToPdf.length !== 6 || result.pixelToPdf.some((n, i) => n !== page.pixelToPdf[i]) || !Array.isArray(result.lines) || !Array.isArray(result.detections) || result.lines.length !== result.detections.length)
        throw Error('RAW_EVIDENCE_IDENTITY');
    const checkQuad = (q) => { if (!Array.isArray(q) || q.length !== 4 || q.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p[0] < -1e-7 || p[0] > page.rasterWidth + 1e-7 || p[1] < -1e-7 || p[1] > page.rasterHeight + 1e-7))
        throw Error('RAW_GEOMETRY_INVALID'); homography(q, q); };
    const score = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
    const ids = new Set(), found = new Set();
    for (const d of result.detections) {
        if (!d.id || ids.has(d.id) || !score(d.score))
            throw Error('RAW_DETECTION_INVALID');
        checkQuad(d.quad);
        ids.add(d.id);
    }
    for (const l of result.lines) {
        if (!ids.has(l.detectionId) || found.has(l.detectionId) || typeof l.text !== 'string' || !score(l.score) || !Array.isArray(l.tokens) || l.recognitionStatus !== (l.text.trim() ? 'recognized' : 'empty'))
            throw Error('RAW_LINE_INVALID');
        found.add(l.detectionId);
        checkQuad(l.rasterQuad);
        let end = 0;
        for (const t of l.tokens) {
            if (typeof t.text !== 'string' || !t.text || !score(t.score) || t.geometry !== 'ctc-estimate' || !Number.isSafeInteger(t.startFrame) || !Number.isSafeInteger(t.endFrameExclusive) || t.startFrame < end || t.endFrameExclusive <= t.startFrame)
                throw Error('RAW_TOKEN_INVALID');
            checkQuad(t.rasterQuad);
            end = t.endFrameExclusive;
        }
        if (l.tokens.map((t) => t.text).join('') !== l.text)
            throw Error('RAW_TOKEN_MISMATCH');
    }
    for (const l of result.lines) {
        const d = result.detections.find(d => d.id === l.detectionId);
        if (!d.stripPlan) {
            if (l.rasterPolygon || l.tokens.some((t) => t.rasterPolygon))
                throw Error('RAW_UNEXPECTED_STRIP');
            validatePlanarOwnership(l, d);
            continue;
        }
        if (d.stripPlan.id !== d.id)
            throw Error('RAW_STRIP_ID');
        const c = { plan: d.stripPlan, width: d.stripPlan.top.length - 1, height: 1, rasterWidth: page.rasterWidth, rasterHeight: page.rasterHeight };
        const check = (poly, q, full) => { if (!poly)
            throw Error('RAW_STRIP_MISSING'); const b = bounds(q), a = full ? 0 : Math.max(0, b.x * c.plan.mapWidth / c.rasterWidth - c.plan.left), z = full ? c.width : Math.min(c.width, (b.x + b.width) * c.plan.mapWidth / c.rasterWidth - c.plan.left); const expected = stripPolygon(c, a, z); if (poly.length !== expected.length || poly.some((p, i) => !p.every(Number.isFinite) || Math.hypot(p[0] - expected[i][0], p[1] - expected[i][1]) > 1e-6))
            throw Error('RAW_STRIP_POLYGON'); const e = bounds(expected); if (Math.max(Math.abs(e.x - b.x), Math.abs(e.y - b.y), Math.abs(e.width - b.width), Math.abs(e.height - b.height)) > 1e-6)
            throw Error('RAW_STRIP_ENVELOPE'); };
        check(l.rasterPolygon, l.rasterQuad, true);
        for (const t of l.tokens)
            check(t.rasterPolygon, t.rasterQuad, false);
        const envelope = (q) => { const b = bounds(q); return [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]]; };
        if (!sameQuad(l.rasterQuad, envelope(l.rasterQuad)))
            lineGeometryError();
        const lineBounds = bounds(l.rasterQuad);
        validateFrameIntervals(l, t => {
            if (typeof t.stripReversed !== 'boolean' || !sameQuad(t.rasterQuad, envelope(t.rasterQuad)))
                lineGeometryError();
            const b = bounds(t.rasterQuad), a = (b.x - lineBounds.x) / lineBounds.width, z = (b.x + b.width - lineBounds.x) / lineBounds.width;
            return t.stripReversed ? { a: 1 - z, b: 1 - a, reverse: true } : { a, b: z, reverse: false };
        });
    }
    const status = !result.detections.length ? 'no-text-detected' : result.lines.some(l => l.recognitionStatus === 'empty') ? 'partial' : 'recognized';
    if (result.status !== status)
        throw Error('RAW_STATUS_INVALID');
}
export async function runNeuralRasterPage(input, runtime, config, signal, decode = decodeRasterImage) {
    const c = structuredClone(config);
    let recognized;
    return runRasterPipeline(input, {
        decode, prepare: async (frame, ctx) => c.illumination ? normalizeIllumination(frame, c.illumination, ctx) : frame,
        detect: (frame, ctx) => {
            if (!c.selectedWordCrop) return detectText(runtime, frame, c.detector, ctx);
            ctx.checkpoint();
            // Region supplied by the explicit word-review action. Its score
            // describes supplied geometry only; the real CTC recognizer still
            // determines the text and recognition score, including empty text.
            return [{ id: 'selected-word-region', quad: rectQuad(frame.width, frame.height), score: 1 }];
        },
        recognize: async (frame, detections, ctx) => { recognized = await recognizeText(runtime, frame, detections, c.recognizer, ctx); return recognized; },
        assemble: async (page, frame, detections, raw) => { if (!recognized || raw !== recognized)
            throw Error('RAW_EVIDENCE_MISSING'); return { documentFingerprint: page.documentFingerprint, pageIndex: page.pageIndex, rasterWidth: frame.width, rasterHeight: frame.height, pixelToPdf: page.pixelToPdf, detections, lines: recognized, status: !detections.length ? 'no-text-detected' : recognized.some(l => l.recognitionStatus === 'empty') ? 'partial' : 'recognized' }; },
        validate: validateNeuralEvidence,
    }, c.limits, signal);
}
