import { describe, expect, it } from 'vitest';
import { patternProblem, searchIndexedPageText } from './searchIndexedPageText';
import type { SearchOptions } from './types';

const options: SearchOptions = { caseSensitive: false, wholeWord: false, useRegex: false };
const source = ['PS-111042.5', 'ps-456', 'XPS-333', 'Ø168.3', 'Ø1683', 'PS-111042x5'];
const find = (query: string, extra: Partial<SearchOptions> = {}) => searchIndexedPageText({
  query, options: { ...options, ...extra }, revisionId: 'revision', pageId: 'a', pageNumber: 1,
  items: source.map((str, x) => ({ str, rect: { x, y: 0, height: 2, width: 3 } })),
});

describe('plain-language pattern search', () => {
  it('uses a terminal * for tags starting with the exact prefix, not tags containing it', () => {
    expect(find('PS-*', { usePattern: true }).map((hit) => hit.rects[0]?.x)).toEqual([0, 1, 5]);
    expect(find('PS-*', { usePattern: true, caseSensitive: true }).map((hit) => hit.rects[0]?.x)).toEqual([0, 5]);
  });

  it('keeps punctuation literal and plain Find unchanged', () => {
    expect(find('PS-111042.5', { usePattern: true })).toHaveLength(1);
    expect(find('Ø168.3')).toHaveLength(1);
    expect(find('PS-*')).toHaveLength(0);
  });

  it('explains an unsupported wildcard without executing it', () => {
    expect(patternProblem('*')).toContain('one *');
    expect(patternProblem('PS-**')).toContain('one *');
    expect(find('PS-**', { usePattern: true })).toHaveLength(0);
  });
});
