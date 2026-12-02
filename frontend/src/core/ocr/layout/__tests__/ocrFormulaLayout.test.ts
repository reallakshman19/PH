import { describe, expect, it } from 'vitest';
import { encodeFormulaStrip, formulaInkMask, planFormulaFraction, type FormulaInk } from '../ocrFormulaLayout';

const width = 150, height = 80;
const ink = (left: number, top: number, right: number, bottom: number): FormulaInk => ({
  left, top, right, bottom, size: (right - left) * (bottom - top),
});
function bitmap(parts: FormulaInk[]) {
  const mask = new Uint8Array(width * height);
  for (const b of parts) {
    for (let y = b.top; y < b.bottom; y += 1) mask.fill(1, y * width + b.left, y * width + b.right);
  }
  return mask;
}
const a = ink(70, 20, 79, 34), b = ink(88, 20, 96, 34);
const c = ink(79, 47, 89, 64), fractionBar = ink(63, 38, 106, 40);
const prefix = [ink(12, 33, 21, 46), ink(33, 36, 48, 39), ink(33, 43, 48, 46)];

describe('formula crop geometry', () => {
  it('separates a fraction and verifies its leading equality without matching expected words', () => {
    const plan = planFormulaFraction(bitmap([...prefix, a,b,c,fractionBar]), width, height);
    expect(plan).toMatchObject({ numerator: [a,b], denominator:[c], leftOperand:prefix[0], radical:false });
  });
  it('requires a connected descending radical and roof', () => {
    const roof = ink(55,7,112,9), stem = ink(55,8,58,65), hook = ink(51,62,57,66);
    expect(planFormulaFraction(bitmap([...prefix, roof, stem, hook, a,b,c,fractionBar]), width, height)?.radical).toBe(true);
    expect(planFormulaFraction(bitmap([...prefix, roof, hook, a,b,c,fractionBar]), width, height)).toBeUndefined();
  });
  it('does not draft clipped or unaccounted ink', () => {
    expect(planFormulaFraction(bitmap([ink(0,20,8,32), a,b,c,fractionBar]), width, height)).toBeUndefined();
    expect(planFormulaFraction(bitmap([a,b,c,fractionBar,ink(131,20,140,30)]), width, height)).toBeUndefined();
  });
  it('encodes superscripts and subscripts only when the OCR transcript accounts for all glyphs', () => {
    expect(encodeFormulaStrip([ink(10,20,24,44), ink(25,13,30,23)], 'r2')).toBe('r^{2}');
    expect(encodeFormulaStrip([ink(10,20,24,44), ink(25,35,30,48)], 'm1')).toBe('m_{1}');
    expect(encodeFormulaStrip([a,b], 'xy2')).toBeUndefined();
    expect(encodeFormulaStrip([a,b], 'x,')).toBeUndefined();
  });
  it('does not mistake a transparent or blank crop for ink', () => {
    expect([...formulaInkMask(new Uint8ClampedArray(40))]).toEqual(Array(10).fill(0));
  });
});
