export function decodeCtc(data, shape, validFrames, contract) {
    const [frames, classes] = shape;
    const { alphabet, blankIndex, domain } = contract;
    if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isSafeInteger(classes) || classes < 2 || frames * classes !== data.length || !Number.isSafeInteger(validFrames) || validFrames < 1 || validFrames > frames)
        throw new Error('CTC_SHAPE_MISMATCH');
    if (alphabet.length !== classes || !Number.isInteger(blankIndex) || blankIndex < 0 || blankIndex >= classes || alphabet[blankIndex] !== '' || alphabet.some((s, i) => typeof s !== 'string' || (i !== blankIndex && !s.length)) || new Set(alphabet).size !== classes || (domain !== 'logits' && domain !== 'probabilities'))
        throw new Error('CTC_ALPHABET_MISMATCH');
    const runs = [];
    let previous = blankIndex;
    for (let t = 0; t < validFrames; t++) {
        const offset = t * classes;
        let max = -Infinity, index = -1, sum = 0;
        for (let c = 0; c < classes; c++) {
            const v = data[offset + c];
            if (!Number.isFinite(v) || (domain === 'probabilities' && (v < 0 || v > 1)))
                throw new Error('CTC_INVALID_TENSOR');
            if (v > max) {
                max = v;
                index = c;
            }
            if (domain === 'probabilities')
                sum += v;
        }
        if (domain === 'logits') {
            for (let c = 0; c < classes; c++)
                sum += Math.exp(data[offset + c] - max);
        }
        else if (Math.abs(sum - 1) > 1e-3)
            throw new Error('CTC_INVALID_PROBABILITIES');
        const score = domain === 'logits' ? 1 / sum : max;
        if (index !== blankIndex) {
            const last = runs[runs.length - 1];
            if (index === previous && last) {
                last.end = t + 1;
                last.logSum += Math.log(score);
                last.count++;
            }
            else
                runs.push({ index, start: t, end: t + 1, logSum: Math.log(score), count: 1 });
        }
        previous = index;
    }
    const emissions = runs.map(r => ({ index: r.index, text: alphabet[r.index], startFrame: r.start, endFrameExclusive: r.end, score: Math.exp(r.logSum / r.count) }));
    return { text: emissions.map(e => e.text).join(''), emissions, validFrames };
}
