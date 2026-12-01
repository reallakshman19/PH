import type { WriterPageSetupV2 } from './types';
import { normalizeWriterRunningHeader } from './writerRunningHeader';

export const WRITER_FOOTER_BOTTOM = 10;
export const WRITER_FOOTER_MIN_BOTTOM_MARGIN = 36;
export const WRITER_FOOTER_SEPARATOR = ' | ';
export const normalizeWriterRunningFooter = normalizeWriterRunningHeader;

export function writerFooterAppearance(setup?: WriterPageSetupV2) {
  const alignment = setup?.runningFooterAlignment;
  return { alignment: alignment === 'center' || alignment === 'right' ? alignment : 'left' as const,
    text: normalizeWriterRunningFooter(setup?.runningFooter), pageNumbers: setup?.footerPageNumbers === true };
}

export function formatWriterFooter(setup: WriterPageSetupV2, index: number, pageCount: number): string {
  const { text, pageNumbers } = writerFooterAppearance(setup);
  const numbers = pageNumbers ? `Page ${index + 1} of ${pageCount}` : '';
  return [text, numbers].filter(Boolean).join(WRITER_FOOTER_SEPARATOR);
}
