import { OPS } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { loadPdfDocumentForOcrRasterizer, type PdfRasterizerDocumentLike } from '../pdfPageRasterizer';
import type { OcrAffineTransform } from '../types';
import { draftFromNativeTableCell, readNativeTableFormula } from './verifiedTableNativeSource';

vi.mock('../pdfPageRasterizer', () => ({ loadPdfDocumentForOcrRasterizer: vi.fn() }));

const cell = { x: 0, y: 0, width: 100, height: 40 };
const upright = [1, 0, 0, -1, 0, 100] as const;

const item = (str: string, x: number, y: number, width: number, size = 10) => ({
  str,
  width,
  transform: [size, 0, 0, size, x, y],
  dir: 'ltr',
});

describe('native formula source ownership', () => {
  it('retains the native minus, grouping, uncertainty, and raised exponent', () => {
    const items = [item('−6.50(2) × 10', 10, 70, 62), item('−4', 73, 76, 9, 6), item('Label', 103, 70, 29)];
    expect(draftFromNativeTableCell(items, cell, upright)).toBe('-6.50(2) \\times 10^{-4}');
  });

  it('refuses intersecting text runs rather than assuming character ownership', () => {
    const items = [item('6.50 × 10', 10, 70, 62), item('−4 LABEL', 73, 76, 31, 6)];
    expect(draftFromNativeTableCell(items, cell, upright)).toBeUndefined();
    expect(draftFromNativeTableCell([], cell, upright)).toBeUndefined();
  });

  it('ignores distant zero-advance runs and refuses them when they could touch the cell', () => {
    const items = [item('6.50 × 10', 10, 70, 62), item('−4', 73, 76, 9, 6)];
    expect(draftFromNativeTableCell([...items, item('x', 150, 70, 0)], cell, upright))
      .toBe('6.50 \\times 10^{-4}');
    expect(draftFromNativeTableCell([...items, item('x', 94, 70, 0)], cell, upright))
      .toBeUndefined();
  });

  it('ignores a thin nominal overlap from an adjacent baseline outside the cell', () => {
    const items = [item('6.50 × 10', 10, 70, 62), item('−4', 73, 76, 9, 6)];
    expect(draftFromNativeTableCell([...items, item('Adjacent row', 10, 101, 56)], cell, upright))
      .toBe('6.50 \\times 10^{-4}');
    expect(draftFromNativeTableCell([...items, item('Touches selection', 10, 100.1, 56)], cell, upright))
      .toBeUndefined();
  });

  it('does not join unrelated numbers into a mantissa across a within-cell gap', () => {
    const exponent = item('−4', 73, 76, 9, 6);
    expect(draftFromNativeTableCell([
      item('4 8.50 × 10', 10, 70, 62), exponent,
    ], cell, upright)).toBeUndefined();
    expect(draftFromNativeTableCell([
      item('4', 10, 70, 6), item('8.50 × 10', 22, 70, 50), exponent,
    ], cell, upright)).toBeUndefined();
  });

  it('uses visual raster orientation with a 90-degree page and shifted CropBox', () => {
    const rotated = [0, 1, 1, 0, -30, -20] as const satisfies OcrAffineTransform;
    const items = [
      { str: '6.50(2) × 10', width: 62, transform: [0, 10, -10, 0, 50, 40], dir: 'ltr' },
      { str: '−4', width: 9, transform: [0, 6, -6, 0, 44, 103], dir: 'ltr' },
    ];
    expect(draftFromNativeTableCell(items, cell, rotated)).toBe('6.50(2) \\times 10^{-4}');
  });

  it.each([
    ['invisible PDF text', OPS.setTextRenderingMode, [3]],
    ['a clipped PDF path', OPS.clip, null],
    ['an even-odd PDF clip', OPS.eoClip, null],
    ['a form with possible bounding-box clipping', OPS.paintFormXObjectBegin, [null, [0, 0, 1, 1]]],
    ['a transparency group', OPS.beginGroup, [{ bbox: [0, 0, 1, 1] }]],
  ])('refuses %s and releases the opened revision', async (_label, operator, args) => {
    const getTextContent = vi.fn().mockResolvedValue({
      items: [item('6.50 × 10', 10, 70, 62), item('-4', 73, 76, 9, 6)],
    });
    const getOperatorList = vi.fn().mockResolvedValue({
      fnArray: [operator, OPS.showText],
      argsArray: [args, []],
    });
    const destroy = vi.fn().mockResolvedValue(undefined);
    const pdf: PdfRasterizerDocumentLike = {
      numPages: 1,
      getPage: vi.fn().mockResolvedValue({ getTextContent, getOperatorList }),
      destroy,
    };
    vi.mocked(loadPdfDocumentForOcrRasterizer).mockResolvedValueOnce(pdf);
    const draft = await readNativeTableFormula({
      pdfBytes: new Uint8Array([1]),
      pageIndex: 0,
      pixelToPdfTransform: upright,
      rasterWidth: 100,
      rasterHeight: 40,
    }, cell, new AbortController().signal);
    expect(draft).toBeUndefined();
    expect(getTextContent).toHaveBeenCalledWith({ disableNormalization: true });
    expect(destroy).toHaveBeenCalledOnce();
  });
});
