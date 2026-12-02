import type { WriterPageSetupV2 } from './types';

export const WRITER_HEADER_MAX_LENGTH = 120;
export const WRITER_HEADER_TOP = 10;
export const WRITER_HEADER_FONT_SIZE = 10;
export const WRITER_HEADER_RULE_Y = 26;
export const WRITER_HEADER_MIN_TOP_MARGIN = 36;
export const WRITER_HEADER_RULE_COLOR = '#334155';
export const WRITER_HEADER_FONT_FAMILY = 'Liberation Sans, Arial, sans-serif';

/** A plain-text running header, not arbitrary HTML or part of the body. */
export function normalizeWriterRunningHeader(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  // Keep headers single-line and exclude non-printing ASCII controls.
  // eslint-disable-next-line no-control-regex
  return [...input.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, WRITER_HEADER_MAX_LENGTH).join('') || undefined;
}

export function writerHeaderAppearance(page?: WriterPageSetupV2) {
  const alignment = page?.runningHeaderAlignment;
  const color = page?.runningHeaderRuleColor;
  return {
    alignment: alignment === 'center' || alignment === 'right' ? alignment : 'left' as const,
    rule: page?.runningHeaderRule !== false,
    ruleColor: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : WRITER_HEADER_RULE_COLOR,
  };
}

export function writerHeaderBounds(page: WriterPageSetupV2) {
  return { left: page.marginLeft, right: page.width - page.marginRight, width: page.width - page.marginRight - page.marginLeft };
}
