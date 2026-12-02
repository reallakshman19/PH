import { describe, expect, it } from 'vitest';
import { layoutDocxFigure } from './docxFigureLayout';
import { createWriterPageSetup } from '../../writerDocumentMode';

describe('Word figure sizing', () => {
  it('treats authored dimensions as points and bounds the original image without stretching', () => {
    const intrinsic = { width: 800, height: 400 };
    expect(layoutDocxFigure({ intrinsic, requestedWidth: 300, requestedHeight: 300, caption: '' })).toEqual({ width: 400, height: 200 });
    expect(layoutDocxFigure({ intrinsic, requestedHeight: 150, caption: 'Caption' })).toEqual({ width: 400, height: 200 });
  });

  it('fits tall figures and their captions together inside a custom printable page', () => {
    const pageSetup = createWriterPageSetup('Custom', { width: 260, height: 320, marginLeft: 40, marginRight: 40, marginTop: 50, marginBottom: 50 });
    const intrinsic = { width: 200, height: 600 };
    const without = layoutDocxFigure({ pageSetup, intrinsic, caption: '' });
    const withCaption = layoutDocxFigure({ pageSetup, intrinsic, caption: 'Figure 1. First line\nAdditional text on a second line.' });
    expect(without.height).toBeLessThan((320 - 100) * 4 / 3);
    expect(withCaption.height).toBeLessThan(without.height);
    expect(Math.abs(withCaption.height - withCaption.width * 3)).toBeLessThan(3);
    expect(() => layoutDocxFigure({ pageSetup, intrinsic, caption: 'Long line\n'.repeat(40) })).toThrow(/cannot fit on one page/);
  });
});
