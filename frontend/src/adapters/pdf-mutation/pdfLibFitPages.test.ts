import { expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { planResizeFit } from '@/core/pdf-mutation/pageFitGeometry';
import { applyNativeFitPlans } from './pdfLibFitPages';

it('fits native points, form widgets and links while retaining detail rather than rasterizing', async () => {
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.create();
  const source = doc.addPage([400, 300]);
  source.setCropBox(20, 30, 220, 320);
  // Match the PDF.js visible intersection rather than trusting an oversized crop.
  source.setMediaBox(-20, 0, 380, 400);
  source.setRotation(lib.degrees(90));
  source.drawText('Native text', { x: 80, y: 200, size: 10 });
  const other = doc.addPage([240, 340]);
  const formField = doc.getForm().createTextField('Fit note');
  formField.addToPage(source, { x: 80, y: 110, width: 100, height: 20 });
  formField.setText('FX-01');
  const widgetBefore = formField.acroField.getWidgets()[0].getRectangle();
  const linkRef = doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 20, 20],
    Dest: [source.ref, 'XYZ', 80, 200, 1],
  }));
  other.node.addAnnot(linkRef);
  const plan = planResizeFit({
    pageIndex: 0, visible: source.getCropBox(), rotation: 90, userUnit: 1,
    target: { width: 200, height: 110 }, orientation: 'landscape', alignment: 'center',
  });
  applyNativeFitPlans(doc, lib, [plan]);
  const result = await lib.PDFDocument.load(await doc.save({ updateFieldAppearances: false }));
  const first = result.getPage(0);
  expect(first.getMediaBox()).toEqual({ x: 10, y: -5, width: 110, height: 200 });
  expect(first.getCropBox()).toEqual(first.getMediaBox());
  expect(first.node.Contents()).toBeInstanceOf(lib.PDFArray);
  const fieldOut = result.getForm().getTextField('Fit note');
  expect(fieldOut.getText()).toBe('FX-01');
  expect(fieldOut.acroField.getWidgets()[0].getRectangle()).toEqual({
    x: widgetBefore.x / 2, y: widgetBefore.y / 2, width: widgetBefore.width / 2, height: widgetBefore.height / 2,
  });
  const link = result.getPage(1).node.Annots()?.lookup(0, lib.PDFDict);
  const dest = link?.lookup(lib.PDFName.of('Dest'), lib.PDFArray);
  expect([2, 3, 4].map(i => dest?.lookup(i, lib.PDFNumber).asNumber())).toEqual([40, 100, 1]);
});
