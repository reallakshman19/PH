import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildExistingTextSpan } from '@/core/existing-text/model';

export async function extractSourceSpans(bytes: Uint8Array, revisionId: string) {
  const pdf = await getDocument({ data: bytes.slice() }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    return items.flatMap((item, sourceIndex) => {
      if (!('str' in item) || !item.str.trim()) return [];
      const [a, b, c, d, e, f] = item.transform;
      return [buildExistingTextSpan({ revisionId, pageId: 'page-1', pageIndex: 0 }, {
        sourceIndex, text: item.str, width: item.width, height: item.height, transform: [a, b, c, d, e, f],
        fontName: item.fontName, direction: item.dir, hasEol: item.hasEOL,
      })];
    });
  } finally {
    await pdf.destroy();
  }
}

export async function sourceParagraphFixture(texts: string[], revisionId: string, fill?: readonly [number, number, number]) {
  const { PDFDocument, StandardFonts, rgb } = await pdfLib();
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  texts.forEach((text, index) => page.drawText(text, { x: 72, y: 700 - index * 14, size: 12, font, ...(fill && { color: rgb(...fill) }) }));
  page.drawText('Unrelated footer', { x: 72, y: 90, size: 12, font });
  const bytes = await doc.save();
  const spans = await extractSourceSpans(bytes, revisionId);
  return { doc: await PDFDocument.load(bytes), spans: spans.filter(span => span.text !== 'Unrelated footer') };
}
