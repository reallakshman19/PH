import { describe, expect, it } from 'vitest';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream } from 'pdf-lib';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';
import { formatNativeRichText } from './nativeRichTextEdit';
import type { PdfAnnotation } from '@/core/annotations/types';

describe('native appearance matching', () => {
  it('formats destination XHTML without replacing its characters or unselected formatting', () => {
    const xml = '<body xmlns="http://www.w3.org/1999/xhtml"><p style="font-weight:bold">Keep <span style="color:#000000;font-size:10pt">this</span></p></body>';
    const updated = formatNativeRichText(xml, 'Keep this', { textColor: '#ff0000', fontSize: 14 });
    const doc = new DOMParser().parseFromString(updated, 'application/xml');
    expect(doc.documentElement.textContent).toBe('Keep this');
    expect(doc.getElementsByTagName('p')[0].getAttribute('style')).toContain('font-weight:bold');
    expect(doc.getElementsByTagName('span')[0].getAttribute('style')).toContain('font-size:14pt');
    expect(doc.getElementsByTagName('span')[0].getAttribute('style')).toContain('color:#ff0000');
  });

  it('regenerates app-created native line paint after reopening and styling', async () => {
    const doc = await PDFDocument.create(); doc.addPage([400, 500]);
    const line: PdfAnnotation = { id: 'line', type: 'line', pageNumber: 1, rect: { x: 100, y: 100, width: 80, height: 60 },
      data: { points: [10, 10, 70, 50], coordinateSpace: 'rect-local', borderColor: '#ff0000', borderWidth: 2, borderStyle: 'solid', opacity: 1 }, createdAt: 1, updatedAt: 1 };
    const first = await writeNativePdfAnnotations(await doc.save(), [line]);
    const source = (await readNativePdfAnnotations(first.bytes)).annotations[0];
    const second = await writeNativePdfAnnotations(first.bytes, [{ ...source, data: { ...source.data, borderColor: '#0000ff', borderWidth: 3, borderStyle: 'dashed' } }]);
    const reopened = (await readNativePdfAnnotations(second.bytes)).annotations[0];
    expect(reopened.data.borderColor).toBe('#0000ff');
    expect(reopened.data.borderWidth).toBe(3);
    const output = await PDFDocument.load(second.bytes);
    const root = output.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const form = root.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream) as PDFRawStream;
    const content = new TextDecoder().decode(decodePDFRawStream(form).decode());
    expect(content).toContain('0 0 1 RG');
    expect(content).toContain('3 w');
    expect(content).toContain('[3 2] 0 d');
  });
});
