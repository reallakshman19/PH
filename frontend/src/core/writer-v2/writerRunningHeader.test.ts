import { describe, expect, it } from 'vitest';
import { createBlankDocumentPdfBytes } from './export/exportCurrentWriterPdf';
import { createBlankWriterDocumentMeta, createWriterPageSetup, updateWriterDocumentPageSetup } from './writerDocumentMode';
import { normalizeWriterRunningHeader, WRITER_HEADER_MAX_LENGTH } from './writerRunningHeader';

describe('Writer running header', () => {
  it('normalizes text and reserves top space only when a header is supplied', () => {
    expect(normalizeWriterRunningHeader('  Alpha\r\nBeta  ')).toBe('Alpha Beta');
    expect(normalizeWriterRunningHeader('A'.repeat(130))).toHaveLength(WRITER_HEADER_MAX_LENGTH);
    expect(normalizeWriterRunningHeader({ text: 'not admitted' })).toBeUndefined();
    const meta = createBlankWriterDocumentMeta({
      pageSetup: createWriterPageSetup('A4', { marginTop: 4, runningHeader: 'Alpha Beta' }),
    });
    expect(meta.pageSetup.marginTop).toBe(36);
    const cleared = updateWriterDocumentPageSetup(meta, { marginTop: 4, runningHeader: '' });
    expect(cleared.pageSetup.runningHeader).toBeUndefined();
    expect(cleared.pageSetup.marginTop).toBe(4);
  });

  it('rejects over-wide PDF header text rather than truncating the exported text', async () => {
    const meta = createBlankWriterDocumentMeta({
      pageSetup: createWriterPageSetup('Custom', {
        width: 250, height: 400, marginLeft: 90, marginRight: 90, runningHeader: 'W'.repeat(40),
      }),
    });
    await expect(createBlankDocumentPdfBytes(meta)).rejects.toThrow('running header is too wide');
  });
});
