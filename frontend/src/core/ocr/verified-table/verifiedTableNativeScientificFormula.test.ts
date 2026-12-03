import { describe, expect, it } from 'vitest';
import { draftNativeScientificFormula, type NativeFormulaGlyph } from './verifiedTableNativeScientificFormula';

const glyph = (text: string, x: number, baseline = 100, fontHeight = 12): NativeFormulaGlyph =>
  ({ text, x, baseline, fontHeight });

describe('source-explicit native scientific formula drafts', () => {
  it('keeps the sign, decimal precision and uncertainty digits on an out-of-order extraction', () => {
    const native = [
      glyph('−11', 132, 94, 7),
      glyph('×', 107),
      glyph('10', 117),
      glyph('−6.67430(15)', 30),
    ];
    expect(draftNativeScientificFormula(native)).toBe('-6.67430(15) \\times 10^{-11}');
    expect(draftNativeScientificFormula(native.map(item => ({
      ...item, x: item.x * 2, baseline: item.baseline * 2, fontHeight: item.fontHeight * 2,
    })))).toBe('-6.67430(15) \\times 10^{-11}');
  });

  it.each(['·', '⋅'])('retains centered dot %s and an explicitly signed Unicode exponent', operator => {
    expect(draftNativeScientificFormula([glyph('+1.6020 ' + operator + ' 10⁺¹⁹', 20)]))
      .toBe('+1.6020 \\cdot 10^{+19}');
  });

  it('can read a split decimal and preserves an unsigned raised exponent without supplying a sign', () => {
    expect(draftNativeScientificFormula([
      glyph('2', 20), glyph('.', 26), glyph('40×10', 28), glyph('3', 61, 94, 8),
    ])).toBe('2.40 \\times 10^{3}');
  });

  it('preserves a negative Unicode exponent carried in the base glyph', () => {
    expect(draftNativeScientificFormula([glyph('2.20×10⁻⁵', 20)]))
      .toBe('2.20 \\times 10^{-5}');
  });

  it.each([
    '2.40 × 102',
    '240 × 10²',
    '2. × 10²',
    '.24 × 10²',
    '2.40 × 10⁻',
    '2.40 × 10⁺-²',
    '2.40 × 10⁻2',
    '2.40 × 10',
    '2.40 × 10^2',
    '2.40 × 10² m',
    'Pressure: 2.40 × 10²',
    '2.40 × 10² 3.2 × 10³',
    '2.40( ) × 10²',
    '2.40 • 10²',
  ])('withholds an unsupported literal %s', source => {
    expect(draftNativeScientificFormula([glyph(source, 20)])).toBeUndefined();
  });

  it('does not assemble multiple body baselines into a scientific expression', () => {
    expect(draftNativeScientificFormula([
      glyph('2.40', 20, 100), glyph('×10', 53, 115), glyph('²', 75, 115),
    ])).toBeUndefined();
  });

  it('withholds exponents when a sign or digit is on an ambiguous baseline', () => {
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('−', 82, 100), glyph('11', 91, 94, 7),
    ])).toBeUndefined();
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('−1', 82, 94, 7), glyph('1', 93, 98, 8),
    ])).toBeUndefined();
  });

  it('withholds shifted, overlapping or nonfinite glyph positions', () => {
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('2', 400, 94, 7),
    ])).toBeUndefined();
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('²', 20),
    ])).toBeUndefined();
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('²', 77, Number.NaN),
    ])).toBeUndefined();
    expect(draftNativeScientificFormula([
      glyph('2.40 × 10', 20), glyph('2', 77, 94, 28),
    ])).toBeUndefined();
  });
});
