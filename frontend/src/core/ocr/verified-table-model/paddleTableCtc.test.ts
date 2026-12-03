import { describe, expect, it } from 'vitest';
import { decodeTableCtc } from './paddleTableCtc';

const alphabet = ['', '-', '1', '.', '0', ' '];

function decode(indices: number[]) {
  const logits = new Float32Array(indices.length * alphabet.length);
  for (const [step, token] of indices.entries()) logits[step * alphabet.length + token] = 1;
  return decodeTableCtc(logits, [1, indices.length, alphabet.length], alphabet);
}

describe('PP-OCRv6 Small table-cell CTC decoding', () => {
  it('keeps a signed decimal and uses blanks to distinguish repeated characters', () => {
    expect(decode([0, 1, 1, 2, 0, 2, 3, 4, 0, 4, 5])).toBe('-11.00');
  });

  it('returns null for a successful blank read', () => {
    expect(decode([0, 5, 5, 0])).toBeNull();
  });

  it('rejects an output that does not match the vocabulary', () => {
    expect(() => decodeTableCtc(new Float32Array(5), [1, 1, 5], alphabet)).toThrow(/vocabulary/);
  });

  it('rejects invalid winning scores', () => {
    expect(() => decodeTableCtc(new Float32Array([Infinity, 0, 0, 0, 0, 0]), [1, 1, 6], alphabet))
      .toThrow(/invalid recognition/);
  });
});
