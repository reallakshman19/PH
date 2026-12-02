/** PaddleOCR's CTC decoder places blank first and the space token last. */
export function decodeTableCtc(
  logits: Float32Array,
  shape: readonly number[],
  alphabet: readonly string[],
): string | null {
  const [batch, steps, classes] = shape;
  if (shape.length !== 3 || batch !== 1 || !steps || classes !== alphabet.length
    || logits.length !== steps * classes || alphabet[0] !== '') {
    throw new Error('PaddleOCR result shape does not match its recognition vocabulary.');
  }

  let text = '';
  let previous = 0;
  for (let step = 0; step < steps; step++) {
    const offset = step * classes;
    let winner = 0;
    for (let index = 1; index < classes; index++) {
      if (logits[offset + index] > logits[offset + winner]) winner = index;
    }
    if (!Number.isFinite(logits[offset + winner])) {
      throw new Error('PaddleOCR returned an invalid recognition result.');
    }
    if (winner !== 0 && winner !== previous) text += alphabet[winner];
    previous = winner;
  }
  return text.trim() || null;
}
