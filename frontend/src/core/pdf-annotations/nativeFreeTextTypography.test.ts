import { readFile } from 'node:fs/promises';
import { URL as NodeURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { FREE_TEXT_FONTS } from '@/core/annotations/freeTextTypography';
import type { PdfAnnotation } from '@/core/annotations/types';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';
import { flattenNativePdfAnnotations } from './flattenNativePdfAnnotations';

describe('portable annotation typography', () => {
  it('paints mixed callout runs and rewrites their appearance after a formatting-only edit', async () => {
    const source = await PDFDocument.create();
    source.addPage([612, 792]);
    const calloutTextRuns = [
      { text: 'New callout ' },
      { text: 'sdf', face: 'serif', fontSize: 23.5 },
      { text: '\nSecond line' },
    ] satisfies NonNullable<PdfAnnotation['data']['calloutTextRuns']>;
    const annotation: PdfAnnotation = {
      id: 'mixed-callout', type: 'callout', pageNumber: 1, createdAt: 1, updatedAt: 1,
      rect: { x: 100, y: 150, width: 250, height: 95 },
      data: { text: 'New callout sdf\nSecond line', fontSize: 12, anchor: { x: 70, y: 180 }, calloutTextRuns },
    };
    const saved = await writeNativePdfAnnotations(await source.save(), [annotation]);
    const readAppearance = async (bytes: Uint8Array) => {
      const doc = await PDFDocument.load(bytes);
      const root = doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
      const appearance = root.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream) as PDFRawStream;
      const fonts = appearance.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
      const commands = new TextDecoder().decode(decodePDFRawStream(appearance).decode());
      const paintedStyles = Array.from(commands.matchAll(/^\/(\S+) ([\d.]+) Tf$/gm), ([, key, size]) => [
        fonts.lookup(PDFName.of(key), PDFDict).lookup(PDFName.of('BaseFont'), PDFName).decodeText(),
        Number(size),
      ]);
      return { doc, root, paintedStyles };
    };
    const first = await readAppearance(saved.bytes);
    expect(first.paintedStyles).toEqual([['Helvetica', 12], ['Times-Roman', 23.5], ['Helvetica', 12]]);
    const [reopened] = (await readNativePdfAnnotations(saved.bytes)).annotations;
    expect(reopened.data.calloutTextRuns).toEqual(calloutTextRuns);

    const editedRuns = [calloutTextRuns[0], { ...calloutTextRuns[1], face: 'mono' as const, fontSize: 32 }, calloutTextRuns[2]];
    const edited = await writeNativePdfAnnotations(saved.bytes, [{
      ...reopened, updatedAt: 2, data: { ...reopened.data, calloutTextRuns: editedRuns },
    }], { replaceManagedAnnotations: true });
    const second = await readAppearance(edited.bytes);
    expect(second.paintedStyles).toEqual([['Helvetica', 12], ['Courier', 32], ['Helvetica', 12]]);
    expect((await readNativePdfAnnotations(edited.bytes)).annotations[0].data.calloutTextRuns).toEqual(editedRuns);

    second.root.set(PDFName.of('Contents'), PDFString.of('Edited outside DocSpace'));
    const [externallyEdited] = (await readNativePdfAnnotations(await second.doc.save())).annotations;
    expect(externallyEdited.data.text).toBe('Edited outside DocSpace');
    expect(externallyEdited.data.calloutTextRuns).toBeUndefined();
  });

  it('embeds the selected Plex face in a native appearance and preserves the font when reopened', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const file = url.split('/').at(-1)?.split('?')[0];
      const bytes = await readFile(new NodeURL('../pdf-fonts/assets/ibm-plex/' + file, import.meta.url));
      return new Response(Uint8Array.from(bytes));
    });
    try {
      const source = await PDFDocument.create();
      source.addPage([612, 792]);
      const fontFamily = FREE_TEXT_FONTS.plexSans.css;
      const saved = await writeNativePdfAnnotations(await source.save(), [{
        id: 'plex-text', type: 'textbox', pageNumber: 1, createdAt: 1, updatedAt: 1,
        rect: { x: 100, y: 150, width: 250, height: 70 },
        data: { text: 'Section Ω 25', fontFamily, fontSize: 16, fontWeight: 'bold', fontStyle: 'italic' },
      }]);

      const reopened = (await readNativePdfAnnotations(saved.bytes)).annotations[0];
      expect(reopened.data).toMatchObject({ fontFamily, fontWeight: 'bold', fontStyle: 'italic', text: 'Section Ω 25' });
      const document = await PDFDocument.load(saved.bytes);
      const root = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
      expect(root.lookup(PDFName.of('DA'), PDFString).decodeText()).toContain('/IBMPlexSans 16 Tf');
      const appearance = root.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream);
      const resources = appearance.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
      const selected = resources.lookup(PDFName.of('IBMPlexSans'), PDFDict);
      expect(selected.get(PDFName.of('BaseFont'))?.toString()).toContain('IBMPlexSans-BoldItalic');
      const descendant = selected.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
      expect(descendant.lookup(PDFName.of('FontDescriptor'), PDFDict).has(PDFName.of('FontFile2'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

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
