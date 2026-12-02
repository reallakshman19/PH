import { describe, expect, it } from 'vitest';
import { createBlankWriterDocumentMeta, createWriterPageSetup, updateWriterDocumentPageSetup } from './writerDocumentMode';
import { formatWriterFooter, writerFooterAppearance } from './writerRunningFooter';
import { useWriterV2Store } from './writerV2Store';
import { createRichTextBoxElement } from './writerElementFactory';
import { createBlankDocumentPdfBytes, exportCurrentWriterPdf } from './export/exportCurrentWriterPdf';

describe('Writer footer configuration', () => {
  it('normalizes footer text, reserves the margin, and removes settings when disabled', () => {
    const setup = createWriterPageSetup('A4', {
      marginBottom: 2, runningFooter: '  Rev B\r\nProject No. 51  ', footerPageNumbers: true, runningFooterAlignment: 'right',
    });
    expect(setup.marginBottom).toBe(36);
    expect(formatWriterFooter(setup, 9, 12)).toBe('Rev B Project No. 51 | Page 10 of 12');
    expect(writerFooterAppearance(setup).alignment).toBe('right');
    const meta = createBlankWriterDocumentMeta({ pageSetup: setup });
    const clear = updateWriterDocumentPageSetup(meta, { marginBottom: 2, runningFooter: '', footerPageNumbers: false });
    expect(clear.pageSetup.runningFooter).toBeUndefined();
    expect(clear.pageSetup.runningFooterAlignment).toBeUndefined();
    expect(clear.pageSetup.footerPageNumbers).toBeUndefined();
    expect(clear.pageSetup.marginBottom).toBe(2);
    expect(formatWriterFooter(clear.pageSetup, 0, 1)).toBe('');
  });

  it('supports page numbers without static text and refuses an over-wide footer', async () => {
    const setup = createWriterPageSetup('A4', { footerPageNumbers: true, marginBottom: 0 });
    expect(formatWriterFooter(setup, 0, 3)).toBe('Page 1 of 3');
    expect(setup.marginBottom).toBe(36);
    const meta = createBlankWriterDocumentMeta({ pageSetup: createWriterPageSetup('Custom', {
      width: 200, height: 300, marginLeft: 90, marginRight: 90, runningFooter: 'Long revision footer', footerPageNumbers: true,
    }) });
    await expect(createBlankDocumentPdfBytes(meta)).rejects.toThrow(/running footer is too wide/);
  });
  it('refuses to export visible body content inside the footer band', async () => {
    const setup = createWriterPageSetup('A4', { footerPageNumbers: true });
    const meta = createBlankWriterDocumentMeta({ pageSetup: setup });
    const element = createRichTextBoxElement({
      documentFingerprint: meta.documentFingerprint, pageIndex: 0, rect: { x: 72, y: 16, width: 170, height: 55 }, text: 'must not cover footer',
    });
    const before = useWriterV2Store.getState();
    try {
      useWriterV2Store.setState({ documentMeta: meta, elements: [element] });
      await expect(exportCurrentWriterPdf({ useWorker: false })).rejects.toThrow(/content enters the footer area/);
    } finally {
      useWriterV2Store.setState(before, true);
    }
  });

});
