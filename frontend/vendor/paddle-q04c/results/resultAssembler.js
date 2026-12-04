import { bounds, applyAffine } from '../geometry/homography';
import { validateNeuralEvidence } from '../pipeline/neuralRasterPipeline';
import { displayRect, quadContains, rasterPdfQuad, validatePageGeometry, validatePdfBox } from './pdfGeometry';
import { stripPolygon } from '../geometry/curvedStrip';
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
function subQuad(q, a, b) { return [lerp(q[0], q[1], a), lerp(q[0], q[1], b), lerp(q[3], q[2], b), lerp(q[3], q[2], a)]; }
/** Space-delimited words only, no invented inter-word spaces; multi-character token slices are estimates. */
function segment(tokens, d, input) {
    const out = [];
    let current = { text: '', parts: [] };
    const flush = () => { if (current.text) {
        out.push(current);
        current = { text: '', parts: [] };
    } };
    tokens.forEach((t, index) => { const chars = Array.from(t.text); let i = 0; while (i < chars.length) {
        if (/\s/u.test(chars[i])) {
            flush();
            i++;
            continue;
        }
        let j = i + 1;
        while (j < chars.length && !/\s/u.test(chars[j]))
            j++;
        current.text += chars.slice(i, j).join('');
        current.parts.push({ quad: subQuad(t.rasterQuad, i / chars.length, j / chars.length), polygon: t.rasterPolygon && d.stripPlan ? (() => { const b = bounds(t.rasterQuad), p = d.stripPlan, w = p.top.length - 1, x = b.x * p.mapWidth / input.rasterWidth - p.left, dx = b.width * p.mapWidth / input.rasterWidth; return stripPolygon({ plan: p, width: w, height: 1, rasterWidth: input.rasterWidth, rasterHeight: input.rasterHeight }, Math.max(0, x + dx * (t.stripReversed ? chars.length - j : i) / chars.length), Math.min(w, x + dx * (t.stripReversed ? chars.length - i : j) / chars.length)); })() : undefined, score: t.score, index });
        i = j;
    } });
    flush();
    return out;
}
export function assembleReviewPage(input, g, evidence) {
    validatePageGeometry(input, g);
    // Conservative review-only admission bounds; not a calibrated production memory budget.
    if (!Array.isArray(evidence?.lines) || !Array.isArray(evidence?.detections) || evidence.lines.length > 10000 || evidence.detections.length > 10000)
        throw Error('REVIEW_EVIDENCE_BUDGET');
    let total = 0;
    for (const l of evidence.lines) {
        if (!Array.isArray(l.tokens) || (total += l.tokens.length) > 100000 || l.tokens.some((t) => typeof t.text !== 'string' || t.text.length > 256))
            throw Error('REVIEW_EVIDENCE_BUDGET');
    }
    validateNeuralEvidence(evidence, input);
    const raw = structuredClone(evidence), det = new Map(raw.detections.map(d => [d.id, d]));
    const diagnostics = [{ level: 'warning', code: 'OCR_COVERAGE_UNVERIFIED', pageIndex: input.pageIndex, message: 'Unqualified PaddleOCR candidate; estimated word geometry and reading order. Not approved for save/export.' }];
    const page = { pageIndex: input.pageIndex, pageNumber: input.pageIndex + 1, pageType: 'scanned', status: raw.lines.some(l => l.recognitionStatus === 'recognized') ? 'partial' : 'failed', geometryProvenance: 'pdf-user-space-v2', viewportTransform: [...g.viewportTransform], width: g.width, height: g.height, words: [], lines: [], blocks: [], diagnostics };
    const wordEvidence = [];
    const items = raw.lines.map(l => { const d = det.get(l.detectionId); if ((!d.stripPlan && (!quadContains(d.quad, l.rasterQuad) || !quadContains(l.rasterQuad, d.quad))) || l.tokens.some(t => !quadContains(l.rasterQuad, t.rasterQuad)))
        throw Error('PDF_RAW_LINE_GEOMETRY_MISMATCH'); const bbox = bounds(l.rasterPolygon ? l.rasterPolygon.map(p => applyAffine(input.pixelToPdf, p)) : rasterPdfQuad(input, l.rasterQuad)); validatePdfBox(g, bbox); return { l, bbox, display: displayRect(g, bbox) }; });
    // Baseline deterministic scan order, NOT a multi-column/layout claim.
    items.sort((a, b) => a.display.y - b.display.y || a.display.x - b.display.x || (a.l.detectionId < b.l.detectionId ? -1 : a.l.detectionId > b.l.detectionId ? 1 : 0));
    for (const { l, bbox } of items) {
        if (l.recognitionStatus === 'empty') {
            diagnostics.push({ level: 'warning', code: 'EMPTY_TEXT', pageIndex: input.pageIndex, message: `Detected line ${l.detectionId} has no recognized text.` });
            continue;
        }
        const prefix = `paddle:${input.pageIndex}:${encodeURIComponent(l.detectionId)}`, lineId = `${prefix}:line`, blockId = `${prefix}:block`, wordIds = [];
        segment(l.tokens, det.get(l.detectionId), input).forEach((word, i) => { const id = `${prefix}:word:${i}`; let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, confidence = 1; for (const part of word.parts) {
            confidence = Math.min(confidence, part.score);
            for (const [x, y] of (part.polygon ? part.polygon.map(p => applyAffine(input.pixelToPdf, p)) : rasterPdfQuad(input, part.quad))) {
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
            }
        } const box = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }; validatePdfBox(g, box); page.words.push({ id, pageIndex: input.pageIndex, text: word.text, normalizedText: word.text.normalize('NFC').toLowerCase(), confidence, bbox: box, lineId, blockId }); wordIds.push(id); wordEvidence.push({ wordId: id, detectionId: l.detectionId, tokenIndices: [...new Set(word.parts.map(p => p.index))], geometry: 'ctc-estimate' }); });
        if (!wordIds.length)
            throw Error('PDF_WORD_SEGMENTATION_EMPTY');
        page.lines.push({ id: lineId, pageIndex: input.pageIndex, text: l.text, confidence: l.score, bbox, rect: { ...bbox }, wordIds: [...wordIds], blockId });
        page.blocks.push({ id: blockId, pageIndex: input.pageIndex, type: 'text', text: l.text, confidence: l.score, bbox: { ...bbox }, rect: { ...bbox }, wordIds: [...wordIds], lineIds: [lineId] });
    }
    if (!page.words.length)
        diagnostics.push({ level: 'error', code: 'OCR_ENGINE_FAILED', pageIndex: input.pageIndex, message: 'No usable recognized text; blank page not established.' });
    return { schema: 'paddle-review-v1', documentFingerprint: input.documentFingerprint, raw, page, wordEvidence, publication: 'BLOCKED_UNQUALIFIED' };
}
