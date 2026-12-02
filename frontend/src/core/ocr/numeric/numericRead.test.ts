import { describe, expect, it } from 'vitest';
import { canonicalNumericRead, compareNumericReads } from './numericRead';

describe('numeric crop review', () => {
  it.each([
    ['−0.7m', '-0.7 m'], ['+1.40 h', '+1.40 h'], ['0.11 km/sec', '0.11 km/s'],
    ['11.2 km s⁻¹', '11.2 km/s'], ['9.77 ms⁻²', '9.77 m/s²'], ['12.0 kPa', '12.0 kPa'],
    ['62 h', '62 h'],
  ])('preserves %s exactly apart from unit spelling/spacing', (raw, normalized) => {
    expect(canonicalNumericRead(raw)).toBe(normalized);
  });
  it.each(['6.4 × 10⁷ J', '½ h', '1/2 h', '7√2 km/s', '10–12 km', '(a) 7 km',
    '10\nkm', '6.2 h\n7.1 h', '4.0 ms^2', '112kmc', '11.', '12 constructor', '12 km 2 m',
    '3.5 km s1', '2 h-', '2 5 km', '3e2 Pa'])('refuses to guess from %s', raw => {
    expect(canonicalNumericRead(raw)).toBeUndefined();
  });
  it('returns only a distinct stable candidate and never changes the baseline', () => {
    expect(compareNumericReads('14h', '1.4 h', '1.4h')).toEqual({
      tesseract: '14h', alternative: '1.4 h', outcome: 'additional',
    });
    expect(compareNumericReads('6.2h', '6.2h', '6.2h')).toEqual({ tesseract: '6.2h', outcome: 'same' });
  });
  it('withholds known dropped-decimal and dropped-sign failures', () => {
    expect(compareNumericReads('M2kmel', '112 km', '112kmc').outcome).toBe('unresolved');
    expect(compareNumericReads('—0.7m', '0.7 m', '-0.7 m').outcome).toBe('unresolved');
    expect(compareNumericReads('a', '1 h', null)).toEqual({ tesseract: 'a', outcome: 'unavailable' });
  });
});
