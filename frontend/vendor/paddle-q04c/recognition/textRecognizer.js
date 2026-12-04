import { rectifyCrop, rotateCrop180 } from '../geometry/cropSampler';
import { rectQuad } from '../geometry/cropSampler';
import { rectifyStrip, stripDimensions, stripPolygon } from '../geometry/curvedStrip';
import { bounds, project } from '../geometry/homography';
import { prepareImageTensor } from '../runtime/tensorPreparation';
import { decodeCtc } from './ctcDecoder';
export function alignTokens(emissions, frames, crop) { if (!Number.isSafeInteger(frames) || frames <= 0)
    throw Error('CTC_ALIGNMENT_INVALID'); return emissions.map(e => { if (e.startFrame < 0 || e.endFrameExclusive > frames || e.endFrameExclusive <= e.startFrame)
    throw Error('CTC_ALIGNMENT_INVALID'); const x = e.startFrame * crop.width / frames, x1 = e.endFrameExclusive * crop.width / frames; const q = [[x, 0], [x1, 0], [x1, crop.height], [x, crop.height]]; return { ...e, rasterQuad: q.map(p => project(crop.cropToRaster, p)), geometry: 'ctc-estimate' }; }); }
async function orient(runtime, crop, c, ctx) { if (!Number.isFinite(c.threshold) || c.threshold < .5 || c.threshold > 1 || ![0, 1].includes(c.flipIndex))
    throw Error('ORIENTATION_POLICY'); const t = prepareImageTensor(crop, c.width, c.height, c.width, c.height, c.image, ctx.signal), o = await runtime.infer(c.modelId, t, ctx.signal); if (o.dims.length !== 2 || o.dims[0] !== 1 || o.dims[1] !== 2)
    throw Error('ORIENTATION_SHAPE'); const [a, b] = o.data; let prob; if (c.domain === 'probabilities') {
    if (a < 0 || b < 0 || a > 1 || b > 1 || Math.abs(a + b - 1) > 1e-3)
        throw Error('ORIENTATION_DOMAIN');
    prob = o.data[c.flipIndex];
}
else if (c.domain === 'logits') {
    const m = Math.max(a, b);
    prob = Math.exp(o.data[c.flipIndex] - m) / (Math.exp(a - m) + Math.exp(b - m));
}
else
    throw Error('ORIENTATION_DOMAIN'); return prob >= c.threshold ? rotateCrop180(crop) : crop; }
/** Unpadded dynamic-width inference only: no guessed frame mask, no truncation. */
export async function recognizeText(runtime, frame, detections, c, ctx) {
    if (![c.height, c.minWidth, c.maxWidth, c.maxCropPixels].every(n => Number.isSafeInteger(n) && n > 0) || c.minWidth > c.maxWidth)
        throw Error('REC_POLICY');
    const out = [];
    for (const d of detections) {
        ctx.checkpoint();
        if (d.stripPlan) {
            const size = stripDimensions(d.stripPlan, frame.width, frame.height, c.height, c.minWidth, c.maxWidth);
            const strip = rectifyStrip(frame, d.stripPlan, size.width, size.height, c.maxCropPixels, ctx.signal);
            const [local] = await recognizeText(runtime, { ...strip, pixelToPdf: [1, 0, 0, 1, 0, 0] }, [{ id: d.id, quad: rectQuad(size.width, size.height), score: d.score }], c, ctx);
            const envelope = (p) => { const b = bounds(p); return [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]]; };
            const rasterPolygon = stripPolygon(strip, 0, size.width);
            const tokens = local.tokens.map(t => { const b = bounds(t.rasterQuad), p = stripPolygon(strip, Math.max(0, b.x), Math.min(size.width, b.x + b.width)); return { ...t, rasterQuad: envelope(p), rasterPolygon: p, stripReversed: t.rasterQuad[0][0] > t.rasterQuad[1][0] }; });
            out.push({ ...local, rasterQuad: envelope(rasterPolygon), rasterPolygon, tokens });
            continue;
        }
        const q = d.quad, len = (i, j) => Math.hypot(q[i][0] - q[j][0], q[i][1] - q[j][1]);
        const width = Math.ceil(c.height * (len(0, 1) + len(2, 3)) / (len(1, 2) + len(3, 0)));
        if (!Number.isSafeInteger(width) || width < c.minWidth || width > c.maxWidth)
            throw Error('REC_WIDTH_UNQUALIFIED');
        let crop = rectifyCrop(frame, q, width, c.height, c.maxCropPixels, ctx.signal);
        if (c.orientation)
            crop = await orient(runtime, crop, c.orientation, ctx);
        const input = prepareImageTensor(crop, width, c.height, width, c.height, c.image, ctx.signal), r = await runtime.infer(c.modelId, input, ctx.signal);
        if (r.dims.length !== 3 || r.dims[0] !== 1)
            throw Error('REC_OUTPUT_SHAPE');
        const result = decodeCtc(r.data, [r.dims[1], r.dims[2]], r.dims[1], c.ctc);
        const tokens = alignTokens(result.emissions, result.validFrames, crop);
        const score = tokens.length ? Math.exp(tokens.reduce((a, b) => a + Math.log(b.score), 0) / tokens.length) : 0;
        out.push({ detectionId: d.id, text: result.text, score, rasterQuad: q, tokens, recognitionStatus: result.text.trim() ? 'recognized' : 'empty' });
    }
    return out;
}
