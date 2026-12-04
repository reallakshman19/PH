import { assembleReviewPage } from './resultAssembler';
import { validatePdfBox } from './pdfGeometry';
/** Check semantic relations independently of the assembler, then check exact raw-to-projection correspondence. */
export function validateReviewBundle(bundle, input, g) {
    if (bundle.schema !== 'paddle-review-v1' || bundle.documentFingerprint !== input.documentFingerprint || bundle.publication !== 'BLOCKED_UNQUALIFIED')
        throw Error('REVIEW_IDENTITY');
    const p = bundle.page;
    if (p.pageIndex !== input.pageIndex || p.pageNumber !== input.pageIndex + 1 || p.width !== g.width || p.height !== g.height || p.geometryProvenance !== 'pdf-user-space-v2' || !['partial', 'failed'].includes(p.status))
        throw Error('REVIEW_PAGE_IDENTITY');
    const ids = new Set();
    for (const node of [...p.words, ...p.lines, ...p.blocks]) {
        if (!node.id || ids.has(node.id) || node.pageIndex !== p.pageIndex || !node.text.trim() || !Number.isFinite(node.confidence) || node.confidence < 0 || node.confidence > 1)
            throw Error('REVIEW_NODE_INVALID');
        ids.add(node.id);
        validatePdfBox(g, node.bbox);
    }
    const words = new Map(p.words.map(w => [w.id, w])), lines = new Map(p.lines.map(l => [l.id, l])), blocks = new Map(p.blocks.map(b => [b.id, b]));
    const sameSet = (a, b) => { const set = new Set(b); return a.length === b.length && new Set(a).size === a.length && a.every(x => set.has(x)); };
    const wordsByLine = new Map(), wordsByBlock = new Map(), linesByBlock = new Map();
    const add = (m, k, v) => { const a = m.get(k); if (a)
        a.push(v);
    else
        m.set(k, [v]); };
    for (const w of p.words) {
        const l = lines.get(w.lineId), b = blocks.get(w.blockId);
        if (!l || !b || l.blockId !== b.id)
            throw Error('REVIEW_WORD_OWNER');
        add(wordsByLine, l.id, w.id);
        add(wordsByBlock, b.id, w.id);
    }
    for (const l of p.lines) {
        if (!blocks.has(l.blockId) || !sameSet(l.wordIds, wordsByLine.get(l.id) ?? []) || l.wordIds.some(id => !words.has(id)))
            throw Error('REVIEW_LINE_OWNER');
        add(linesByBlock, l.blockId, l.id);
    }
    for (const b of p.blocks) {
        if (b.type !== 'text' || !sameSet(b.lineIds, linesByBlock.get(b.id) ?? []) || !sameSet(b.wordIds, wordsByBlock.get(b.id) ?? []))
            throw Error('REVIEW_BLOCK_OWNER');
    }
    if ((p.status === 'failed') !== !p.words.length || bundle.wordEvidence.length !== p.words.length)
        throw Error('REVIEW_COVERAGE');
    const expected = assembleReviewPage(input, g, bundle.raw);
    // Deterministic serialization is intentional: detects any projection mutation; not an independent OCR oracle.
    if (JSON.stringify(p) !== JSON.stringify(expected.page) || JSON.stringify(bundle.wordEvidence) !== JSON.stringify(expected.wordEvidence))
        throw Error('REVIEW_PROJECTION_MISMATCH');
}
export function validateReviewPageSet(pages, requested) {
    if (new Set(requested).size !== requested.length || requested.some(n => !Number.isSafeInteger(n) || n < 0) || pages.length !== requested.length || pages.some((p, i) => p.pageIndex !== requested[i] || p.pageNumber !== p.pageIndex + 1))
        throw Error('REVIEW_PAGE_SET');
}
/** No unqualified output can be promoted by the review adapter. Production promotion requires new audited code. */
export function assertReviewExportAllowed(_bundle) { throw Error('PADDLE_EXPORT_BLOCKED_UNQUALIFIED'); }
