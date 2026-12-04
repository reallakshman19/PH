import { verifyAsset } from './modelIntegrity';
/** Dictionary contains only regular classes; inserted blank/space positions are explicitly qualified from the actual model. */
export async function loadVerifiedVocabulary(spec, load, signal) {
    const s = structuredClone(spec);
    if (!Number.isSafeInteger(s.classes) || s.classes < 2 || !Number.isInteger(s.blankIndex) || s.blankIndex < 0 || s.blankIndex >= s.classes || !['logits', 'probabilities'].includes(s.domain) || (s.spaceIndex !== undefined && (!Number.isInteger(s.spaceIndex) || s.spaceIndex < 0 || s.spaceIndex >= s.classes || s.spaceIndex === s.blankIndex)))
        throw Error('VOCAB_SPEC_INVALID');
    const bytes = (await load(s.asset, signal)).slice(0);
    await verifyAsset(s.asset, bytes, signal);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    let parsed;
    if (s.format === 'json-array')
        parsed = JSON.parse(text);
    else if (s.format === 'newline')
        parsed = text.replace(/\r?\n$/, '').split(/\r?\n/);
    else
        throw Error('VOCAB_FORMAT_INVALID');
    if (!Array.isArray(parsed) || parsed.some(t => typeof t !== 'string' || !t.length) || parsed.length !== s.classes - 1 - (s.spaceIndex === undefined ? 0 : 1))
        throw Error('VOCAB_COUNT_MISMATCH');
    let i = 0;
    const alphabet = Array.from({ length: s.classes }, (_, n) => n === s.blankIndex ? '' : n === s.spaceIndex ? ' ' : parsed[i++]);
    if (new Set(alphabet).size !== s.classes)
        throw Error('VOCAB_DUPLICATE');
    signal?.throwIfAborted();
    return { alphabet, blankIndex: s.blankIndex, domain: s.domain };
}
