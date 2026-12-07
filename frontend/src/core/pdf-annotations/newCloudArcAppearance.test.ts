import { describe, expect, it } from 'vitest';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString, degrees } from 'pdf-lib';
import { cloudArcPath } from '@/core/annotations/cloudArcGeometry';
import type { PdfAnnotation } from '@/core/annotations/types';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';
import { flattenNativePdfAnnotations } from './flattenNativePdfAnnotations';

const k = PDFName.of;
const text = (form: PDFStream) => new TextDecoder().decode(decodePDFRawStream(form as PDFRawStream).decode());
const normal = (root: PDFDict) => root.lookup(k('AP'), PDFDict).lookup(k('N'), PDFStream);
function topCurveDelta(content: string) {
  const lines = content.split('\n');
  const chordY = Number(lines.find((line) => line.endsWith(' m'))?.split(' ')[1]);
  const controlY = Number(lines.find((line) => line.endsWith(' c'))?.split(' ')[1]);
  expect(Number.isFinite(chordY) && Number.isFinite(controlY)).toBe(true);
  return controlY - chordY;
}
function findAnnotations(doc: PDFDocument) {
  const array = doc.getPage(0).node.lookup(k('Annots'), PDFArray);
  return Array.from({ length: array.size() }, (_, index) => array.lookup(index, PDFDict));
}
function annotation(style: 'convex' | 'concave', index: number): PdfAnnotation {
  return { id: `cloud-${style}`, type: 'shape-cloud', pageNumber: 1, createdAt: 1, updatedAt: 1,
    rect: { x: 25, y: 30 + index * 100, width: 164, height: 69 },
    data: { cloudArcStyle: style, borderColor: '#0000ff', backgroundColor: 'transparent', borderWidth: 2, opacity: 0.6, borderStyle: 'dashed' } };
}

describe('explicit revision cloud direction', () => {
  it.each([0, 90, 180, 270])('writes opposite portable curve directions and reopens them at page rotation %s', async (rotation) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([450, 550]);
    page.setRotation(degrees(rotation));
    page.setCropBox(10, 20, 400, 500);
    const items = [annotation('convex', 0), annotation('concave', 1)];
    const { bytes } = await writeNativePdfAnnotations(await doc.save(), items);
    const apps = findAnnotations(await PDFDocument.load(bytes));
    const streams = apps.map((root) => text(normal(root)));
    expect(apps.map((root) => root.lookup(k('Subtype'), PDFName).decodeText())).toEqual(['Square', 'Square']);
    expect(topCurveDelta(streams[0])).toBeGreaterThan(0);
    expect(topCurveDelta(streams[1])).toBeLessThan(0);
    expect(streams.every((stream) => stream.includes('0 0 1 RG\n2 w\n[3 2] 0 d\n') && stream.endsWith('h\nS\nQ\n'))).toBe(true);

    const reopened = (await readNativePdfAnnotations(bytes)).annotations;
    expect(reopened.map(({ rect, data }) => [rect, data.cloudArcStyle])).toEqual(items.map(({ rect, data }) => [rect, data.cloudArcStyle]));
    const resaved = await writeNativePdfAnnotations(bytes, reopened);
    expect(findAnnotations(await PDFDocument.load(resaved.bytes)).map((root) => text(normal(root)))).toEqual(streams);

    const flattened = await PDFDocument.load(await flattenNativePdfAnnotations(bytes));
    expect(flattened.getPage(0).node.Annots()).toBeUndefined();
    const forms = flattened.getPage(0).node.Resources()!.lookup(k('XObject'), PDFDict);
    expect(forms.keys().map((key) => text(forms.lookup(key, PDFStream)))).toEqual(expect.arrayContaining(streams));
  });

  it('does not replace native vendor artwork, even with cached custom cloud direction', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const artwork = 'q 1 0 0 rg 3 3 24 9 re f Q';
    const form = doc.context.register(doc.context.flateStream(artwork, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 40], Resources: {} }));
    const vendor = doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [20, 60, 100, 100],
      BE: { S: k('C'), I: 1 }, AP: { N: form }, P: page.ref, NM: PDFString.of('vendor'),
      PDFHubData: PDFString.of(JSON.stringify({ cloudArcStyle: 'convex' })) });
    page.node.set(k('Annots'), doc.context.obj([doc.context.register(vendor)]));
    const bytes = await doc.save();
    const imported = await readNativePdfAnnotations(bytes);
    const resaved = await writeNativePdfAnnotations(bytes, imported.annotations);
    expect(text(normal(findAnnotations(await PDFDocument.load(resaved.bytes))[0]))).toBe(artwork);
  });

  it.each(['convex', 'concave'] as const)('keeps curves bounded on thin %s clouds', (style) => {
    const result = cloudArcPath(128, 8, style, 2)!;
    expect(result.curves.length).toBeGreaterThan(4);
    expect(result.curves.at(-1)?.[2]).toEqual(result.start);
    expect(result.curves.flat().every(([x, y]) => x >= 1 && x <= 127 && y >= 1 && y <= 7)).toBe(true);
  });
});
