import { assembleReviewPage } from '../results/resultAssembler';
import { validateReviewBundle, validateReviewPageSet } from '../results/resultValidator';
import { validatePageGeometry } from '../results/pdfGeometry';
function admit(page, fingerprint) {
    if (!page.imageBytes?.length || page.rasterWidth === undefined || page.rasterHeight === undefined || !page.pixelToPdfTransform || !page.viewportTransform)
        throw Error('PADDLE_RASTER_REQUIRED');
    const raster = { documentFingerprint: fingerprint, pageIndex: page.pageIndex, imageBytes: page.imageBytes.slice(), rasterWidth: page.rasterWidth, rasterHeight: page.rasterHeight, pixelToPdf: [...page.pixelToPdfTransform] };
    // Existing region rasterizer returns region width/height, NOT full viewport dimensions.
    if (page.region && (!page.fullViewport || page.width !== page.region.width || page.height !== page.region.height))
        throw Error('PADDLE_REGION_FULL_VIEWPORT_REQUIRED');
    const geometry = { width: page.region ? page.fullViewport.width : page.width, height: page.region ? page.fullViewport.height : page.height, viewportTransform: [...page.viewportTransform], region: page.region ? { ...page.region } : undefined };
    validatePageGeometry(raster, geometry);
    return { raster, geometry };
}
/** Review-only vertical seam. Never install in default registry or publish to project state. No native passthrough or mixed merge here. */
export async function recognizeForReview(input, createWorker, timeoutMs) {
    input.abortSignal?.throwIfAborted();
    const { documentFingerprint, abortSignal } = input, profileId = input.profile.id;
    if (!documentFingerprint.trim() || !profileId.trim() || !input.pages.length || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
        throw Error('PADDLE_REVIEW_INPUT');
    const requested = input.pages.map(p => p.pageIndex);
    if (new Set(requested).size !== requested.length || requested.some(n => !Number.isSafeInteger(n) || n < 0))
        throw Error('REVIEW_PAGE_SET');
    // Snapshot metadata before worker creation; validate each page and copy its raster bytes immediately before submission.
    const pages = input.pages.map(p => ({ ...p, region: p.region ? { ...p.region } : undefined, fullViewport: p.fullViewport ? { ...p.fullViewport } : undefined, pixelToPdfTransform: p.pixelToPdfTransform ? [...p.pixelToPdfTransform] : undefined, viewportTransform: p.viewportTransform ? [...p.viewportTransform] : undefined }));
    const worker = createWorker();
    const evidence = [];
    try {
        for (const page of pages) {
            abortSignal?.throwIfAborted();
            const { raster, geometry } = admit(page, documentFingerprint);
            const raw = await worker.recognize(raster, timeoutMs, abortSignal);
            abortSignal?.throwIfAborted();
            const item = assembleReviewPage(raster, geometry, raw);
            validateReviewBundle(item, raster, geometry);
            evidence.push(item);
        }
        const result = { documentFingerprint, createdAt: new Date().toISOString(), engineId: 'paddle-ocr', profileId, pages: evidence.map(e => e.page), diagnostics: evidence.flatMap(e => e.page.diagnostics) };
        validateReviewPageSet(result.pages, requested);
        abortSignal?.throwIfAborted();
        return { result, evidence, publication: 'BLOCKED_UNQUALIFIED' };
    }
    finally {
        worker.close();
    }
}
