import { describe, expect, it } from 'vitest';
import { degrees, decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString } from 'pdf-lib';
import type { PageNode } from '@/core/pages/types';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';
import { writeNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationWriter';
import { planEditableCalloutCopy } from './editableCalloutCopy';

const name = PDFName.of;
const node: PageNode = { pageId: 'first', documentKey: 'doc', originalPageNumber: 1,
  currentIndex: 0, width: 600, height: 800, rotation: 90 };
const style = { face: 'mono', size: 17.25 } as const;
const originalAppearance = 'q 0.5 0 0 rg 0 0 150 40 re f Q';

async function fixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([node.width, node.height]);
  page.setRotation(degrees(90));
  const ap = pdf.context.register(pdf.context.flateStream(originalAppearance,
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 40] }));
  const root = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'FreeText', IT: 'FreeTextCallout', P: page.ref, NM: PDFString.of('orig'),
    Rect: [50, 100, 90, 250], RD: [0, 0, 0, 30], Rotate: 90,
    CL: [67, 100, 67, 112, 68, 130], LE: 'OpenArrow', Contents: PDFString.of('Pipe 25'),
    RC: PDFString.of('<body><p>Pipe 25</p></body>'), DA: PDFString.of('/Helvetica 12 Tf 0 0 0 rg'),
    AP: { N: ap },
  }));
  page.node.set(name('Annots'), pdf.context.obj([root]));
  const bytes = await pdf.save();
  const source = (await readNativePdfAnnotations(bytes)).annotations[0];
  if (source.type !== 'callout') throw new Error('Fixture is not a callout');
  return { bytes, source: { ...source, type: source.type, pageId: node.pageId } };
}

describe('editable import callout copy', () => {
  it('leaves the source rich text, appearance and leader intact and creates a fresh upright callout', async () => {
    const { bytes, source } = await fixture();
    const plan = planEditableCalloutCopy(source, node, style);
    if (!('copy' in plan)) throw new Error(plan.reason);
    const copy = { ...plan.copy, id: 'fresh-copy' };
    const dx = copy.rect.x - source.rect.x;
    const dy = copy.rect.y - source.rect.y;
    expect(copy.data.nativeSourceRef).toBeUndefined();
    expect(copy.data.nativeInterop).toBeUndefined();
    expect(copy.data.nativeCopySource).toBeUndefined();
    expect(copy.data.anchor).toEqual({ x: source.data.anchor!.x + dx, y: source.data.anchor!.y + dy });
    expect(copy.data.knee).toEqual({ x: source.data.knee!.x + dx, y: source.data.knee!.y + dy });
    const saved = await writeNativePdfAnnotations(bytes, [source, copy], { replaceManagedAnnotations: true });
    const output = await PDFDocument.load(saved.bytes);
    const original = await PDFDocument.load(bytes);
    const roots = (pdf: PDFDocument) => pdf.getPage(0).node.lookup(name('Annots'), PDFArray);
    expect(roots(output).size()).toBe(2);
    const savedOriginal = roots(output).lookup(0, PDFDict);
    const originalRoot = roots(original).lookup(0, PDFDict);
    for (const key of ['Rect', 'CL', 'RC', 'DA', 'Rotate']) {
      expect(savedOriginal.get(name(key))?.toString()).toBe(originalRoot.get(name(key))?.toString());
    }
    function appearance(root: PDFDict) {
      const ap = root.lookup(name('AP'), PDFDict).lookup(name('N'), PDFStream) as PDFRawStream;
      return new TextDecoder().decode(decodePDFRawStream(ap).decode());
    }
    expect(appearance(savedOriginal)).toBe(originalAppearance);
    const restyled = roots(output).lookup(1, PDFDict);
    expect(restyled.get(name('RC'))).toBeUndefined();
    expect(restyled.lookup(name('DA'), PDFString).decodeText()).toContain('/Courier 17.25 Tf');
    expect(appearance(restyled)).toMatch(/0 1 -1 0 [\d.]+ [\d.]+ cm/);
    const reopened = (await readNativePdfAnnotations(saved.bytes)).annotations.find((a) => a.id === 'fresh-copy');
    expect(reopened?.data).toMatchObject({
      text: 'Pipe 25', nativeOrientationAdjustment: 270, nativeAppearanceImported: false,
      fontSize: 17.25, anchor: copy.data.anchor, knee: copy.data.knee,
    });
  });

  it('refuses ambiguous input, stale page identity, unsupported text and invalid size', async () => {
    const { source } = await fixture();
    expect(planEditableCalloutCopy(source, { ...node, pageId: 'other' }, style)).toHaveProperty('reason');
    expect(planEditableCalloutCopy(source, node, { ...style, size: 145 })).toHaveProperty('reason');
    expect(planEditableCalloutCopy({ ...source, data: { ...source.data, text: 'Pipe ℄' } }, node, style)).toHaveProperty('reason');
    expect(planEditableCalloutCopy({ ...source, data: { ...source.data, nativeIdentityAmbiguous: true } }, node, style)).toHaveProperty('reason');
    expect(planEditableCalloutCopy({ ...source, rect: { x: 0, y: 0, width: 800, height: 600 } }, node, style)).toHaveProperty('reason');
  });
});
