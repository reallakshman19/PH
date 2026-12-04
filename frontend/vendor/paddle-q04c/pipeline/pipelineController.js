import { applyAffine, homography } from '../geometry/homography';
export class PipelineError extends Error {
    stage;
    code;
    constructor(stage, code, cause) {
        super(`${stage}: ${code}`, { cause });
        this.stage = stage;
        this.code = code;
        this.name = 'PipelineError';
    }
}
function checkFrame(frame, limits) {
    const { width: w, height: h, rgba, pixelToPdf } = frame;
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0 || w * h > limits.maxPixels || rgba.length !== w * h * 4)
        throw new Error('INVALID_RASTER');
    applyAffine(pixelToPdf, [0, 0]);
}
/** Cooperative timeout: worker owner must terminate an unresponsive worker. No unsafe Promise.race cleanup. */
export async function runRasterPipeline(input, modules, limits, external) {
    if (Object.values(limits).some(n => !Number.isSafeInteger(n) || n <= 0) || limits.timeoutMs > 2147483647)
        throw new PipelineError('input', 'INVALID_LIMITS');
    const { rasterWidth: w, rasterHeight: h } = input;
    if (!input.documentFingerprint || !Number.isSafeInteger(input.pageIndex) || input.pageIndex < 0 || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0 || w * h > limits.maxPixels || !input.imageBytes.length || input.imageBytes.length > limits.maxEncodedBytes)
        throw new PipelineError('input', 'INVALID_PAGE');
    try {
        applyAffine(input.pixelToPdf, [0, 0]);
    }
    catch (e) {
        throw new PipelineError('input', 'INVALID_TRANSFORM', e);
    }
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('CANCELLED'));
    if (external?.aborted)
        abort();
    else
        external?.addEventListener('abort', abort, { once: true });
    const deadline = performance.now() + limits.timeoutMs;
    const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), limits.timeoutMs);
    const releases = [];
    const ctx = { signal: controller.signal, checkpoint() { if (performance.now() >= deadline && !controller.signal.aborted)
            controller.abort(new Error('TIMEOUT')); controller.signal.throwIfAborted(); }, defer(fn) { releases.push(fn); } };
    let stage = 'decode', primary, result, completed = false;
    try {
        ctx.checkpoint();
        const raster = await modules.decode(input, ctx);
        ctx.checkpoint();
        checkFrame(raster, limits);
        if (raster.width !== w || raster.height !== h || raster.pixelToPdf.some((n, i) => n !== input.pixelToPdf[i]))
            throw new Error('RASTER_CONTRACT_MISMATCH');
        stage = 'prepare';
        const frame = await modules.prepare(raster, ctx);
        ctx.checkpoint();
        checkFrame(frame, limits);
        // R01 permits only geometry-preserving filters; transforms that change geometry require a new qualified contract.
        if (frame.width !== w || frame.height !== h || frame.pixelToPdf.some((n, i) => n !== input.pixelToPdf[i]))
            throw new Error('PREPROCESS_GEOMETRY_CHANGED');
        stage = 'detect';
        const detections = await modules.detect(frame, ctx);
        ctx.checkpoint();
        if (detections.length > limits.maxDetections)
            throw new Error('DETECTION_BUDGET_EXCEEDED');
        const ids = new Set();
        for (const d of detections) {
            if (!d.id || ids.has(d.id) || !Number.isFinite(d.score) || d.score < 0 || d.score > 1 || d.quad.some(([x, y]) => x < 0 || x > w || y < 0 || y > h))
                throw new Error('INVALID_DETECTION');
            homography(d.quad, d.quad);
            ids.add(d.id);
        }
        stage = 'recognize';
        const raw = await modules.recognize(frame, detections, ctx);
        ctx.checkpoint();
        const found = new Set();
        for (const line of raw) {
            if (!ids.has(line.detectionId) || found.has(line.detectionId) || typeof line.text !== 'string' || !Number.isFinite(line.score) || line.score < 0 || line.score > 1 || line.rasterQuad.some(([x, y]) => x < 0 || x > w || y < 0 || y > h))
                throw new Error('INVALID_RECOGNITION');
            homography(line.rasterQuad, line.rasterQuad);
            found.add(line.detectionId);
        }
        if (found.size !== ids.size)
            throw new Error('RECOGNITION_COVERAGE_MISMATCH');
        stage = 'assemble';
        result = await modules.assemble(input, frame, detections, raw, ctx);
        ctx.checkpoint();
        stage = 'validate';
        modules.validate(result, input);
        ctx.checkpoint();
        completed = true;
    }
    catch (e) {
        const reason = controller.signal.aborted ? controller.signal.reason : e;
        primary = new PipelineError(stage, reason instanceof Error ? reason.message : 'STAGE_FAILED', e);
    }
    finally {
        const cleanupErrors = [];
        for (const release of releases.reverse()) {
            try {
                await release();
            }
            catch (e) {
                cleanupErrors.push(e);
            }
        }
        clearTimeout(timer);
        external?.removeEventListener('abort', abort);
        if (!primary && !cleanupErrors.length) {
            try {
                ctx.checkpoint();
            }
            catch (e) {
                primary = new PipelineError('cleanup', controller.signal.reason instanceof Error ? controller.signal.reason.message : 'CANCELLED', e);
            }
        }
        if (cleanupErrors.length)
            primary = new PipelineError('cleanup', 'RESOURCE_RELEASE_FAILED', new AggregateError(primary ? [primary, ...cleanupErrors] : cleanupErrors));
    }
    if (primary)
        throw primary;
    if (!completed)
        throw new PipelineError(stage, 'NO_RESULT');
    return result;
}
