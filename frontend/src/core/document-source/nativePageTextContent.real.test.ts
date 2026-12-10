import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readNativePageTextContent } from './nativePageTextContent';
import { readPageTextItems } from '../../adapters/pdf-renderer/pageTextContentCache';

async function open(text: string) {
  const source = await PDFDocument.create();
  const page = source.addPage([300, 200]);
  const font = await source.embedFont(StandardFonts.Helvetica);
  page.drawText(text, { x: 24, y: 120, size: 12, font });
  const bytes = await source.save();
  return getDocument({ data: bytes.slice(), useSystemFonts: true }).promise;
}

describe('shared native page evidence on actual PDF.js documents', () => {
  it('shares normalized renderer and native evidence, retains font styles and separates raw policy', async () => {
    const doc = await open('W+T1+P1 -1722');
    try {
      const page = await doc.getPage(1);
      const renderer = readPageTextItems(page, undefined, 'renderer');
      const normalized = readNativePageTextContent(page, 'normalized', () => page.getTextContent(), undefined, 'OCR');
      const [items, content] = await Promise.all([renderer, normalized]);
      expect(items).toBe(content.items);
      expect(Object.keys(content.styles)).not.toHaveLength(0);
      const raw = await readNativePageTextContent(page, 'raw', () => page.getTextContent({disableNormalization:true}), undefined, 'native formula');
      expect(raw).not.toBe(content);
      expect(raw.items.flatMap(i => 'str' in i ? [i.str] : []).join('')).toContain('W+T1+P1 -1722');
      expect(await readNativePageTextContent(page, 'raw', () => page.getTextContent({disableNormalization:true}), undefined, 'native region')).toBe(raw);
      expect(await readPageTextItems(page, undefined, 'warm renderer')).toBe(items);
    } finally { await doc.destroy(); }
  });

  it('isolates same-number pages in different immutable PDF documents', async () => {
    const first = await open('L1 -1049');
    const second = await open('L1 -9095');
    try {
      const a = await first.getPage(1), b = await second.getPage(1);
      const [x,y] = await Promise.all([readPageTextItems(a,undefined,'first'), readPageTextItems(b,undefined,'second')]);
      expect(x).not.toBe(y);
      expect(x.flatMap(i=>'str'in i?[i.str]:[]).join('')).toContain('-1049');
      expect(y.flatMap(i=>'str'in i?[i.str]:[]).join('')).toContain('-9095');
    } finally { await Promise.all([first.destroy(),second.destroy()]); }
  });

  it('cancels one real PDF consumer without cancelling the equivalent active request', async () => {
    const doc = await open('HYD OPE SUS EXP');
    try {
      const page = await doc.getPage(1);
      const controller = new AbortController();
      const cancelled = readPageTextItems(page,controller.signal,'cancelled renderer');
      const retained = readNativePageTextContent(page,'normalized',()=>page.getTextContent(),undefined,'active OCR');
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
      const content = await retained;
      expect(content.items.flatMap(i=>'str'in i?[i.str]:[]).join('')).toContain('HYD OPE SUS EXP');
      expect(await readPageTextItems(page,undefined,'warm')).toBe(content.items);
    } finally { await doc.destroy(); }
  });
});
