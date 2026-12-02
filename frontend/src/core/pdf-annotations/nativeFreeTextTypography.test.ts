import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import type { PdfAnnotation } from '@/core/annotations/types';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';
import { flattenNativePdfAnnotations } from './flattenNativePdfAnnotations';

describe('portable annotation typography', () => {
  it.each([
    ['textbox', 'Times New Roman, Times, serif', 'Times-Roman', 'Times-BoldItalic'],
    ['callout', 'Courier New, Courier, monospace', 'Courier', 'Courier-BoldOblique'],
  ] as const)('writes %s typography into the editable appearance and flatten output', async (type, fontFamily, pdfFont, paintedFace) => {
    const source = await PDFDocument.create();
    source.addPage([612, 792]);
    const annotation: PdfAnnotation = {
      id: 'test-font', type, pageNumber: 1, createdAt: 1, updatedAt: 1,
      rect: { x: 100, y: 150, width: 250, height: 70 },
      data: { text: 'Pipe 25', fontFamily, fontSize: 17.25, fontWeight: 'bold', fontStyle: 'italic',
        ...(type === 'callout' && { anchor: { x: 70, y: 180 } }) },
    };
    const saved = await writeNativePdfAnnotations(await source.save(), [annotation]);
    const result = await PDFDocument.load(saved.bytes);
    const page = result.getPage(0);
    const root = page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect(root.lookup(PDFName.of('DA'), PDFString).decodeText()).toMatch(
      new RegExp(`/${pdfFont} 17\\.25 Tf`),
    );
    const appearance = root.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream) as PDFRawStream;
    const fonts = appearance.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
    const font = fonts.lookup(fonts.keys()[0], PDFDict);
    expect(font.lookup(PDFName.of('BaseFont'), PDFName).decodeText()).toBe(paintedFace);
    expect(new TextDecoder().decode(decodePDFRawStream(appearance).decode())).toMatch(/17\.25 Tf/);

    const reopened = (await readNativePdfAnnotations(saved.bytes)).annotations[0];
    expect(reopened.data).toMatchObject({ fontFamily, fontSize: 17.25, fontWeight: 'bold', fontStyle: 'italic' });
    const edited = await writeNativePdfAnnotations(saved.bytes, [{
      ...reopened, updatedAt: 2,
      data: { ...reopened.data, fontFamily: 'Helvetica, Arial, sans-serif' },
    }], { replaceManagedAnnotations: true });
    const editedDoc = await PDFDocument.load(edited.bytes);
    const editedRoot = editedDoc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect(editedRoot.lookup(PDFName.of('DA'), PDFString).decodeText()).toContain('/Helvetica 17.25 Tf');

    const flattened = await PDFDocument.load(await flattenNativePdfAnnotations(saved.bytes));
    expect(flattened.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    const forms = flattened.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
    const flattenedAppearances = forms?.values().map((ref) => flattened.context.lookup(ref, PDFStream) as PDFRawStream) ?? [];
    expect(flattenedAppearances.some((form) => {
      const formFonts = form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict)?.lookupMaybe(PDFName.of('Font'), PDFDict);
      return formFonts?.keys().some((key) =>
        formFonts.lookup(key, PDFDict).lookup(PDFName.of('BaseFont'), PDFName).decodeText() === paintedFace);
    })).toBe(true);
  });
});
