import { describe, expect, it } from 'vitest';
import { formatVerifiedTableCsv } from '../verifiedTableCsv';

describe('formatVerifiedTableCsv', () => {
  it('preserves the table shape and distinguishes unresolved cells from confirmed blanks', () => {
    const rows = [[{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 'd' }, { id: 'e' }, { id: 'f' }]];
    const confirmed = new Map([['a', 'PS-85174'], ['b', ''], ['d', '⌀168.3, \"A\"'], ['f', '-9.77e-2']]);
    expect(formatVerifiedTableCsv(rows, confirmed)).toBe(
      '"PS-85174","","[unresolved]"\r\n"⌀168.3, ""A""","[unresolved]","-9.77e-2"\r\n',
    );
  });

  it('makes spreadsheet formulas inert while preserving signed numeric values and multiline text', () => {
    const rows = [[{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]];
    const confirmed = new Map([['a', '=2+3'], ['b', '  @SUM(A1)'], ['c', '+0.11'], ['d', 'line 1\nline 2']]);
    expect(formatVerifiedTableCsv(rows, confirmed)).toBe(
      "\"'=2+3\",\"'  @SUM(A1)\",\"+0.11\",\"line 1\nline 2\"\r\n",
    );
  });
});
