import { expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { applyPdfResizeAtOriginalScale } from './pdfNativePageResize';

it('sets real paper and visible boundaries on rotated, pre-cropped sheets without moving native controls', async () => {
  const lib = await pdfLib();
  const pdf = await lib.PDFDocument.create();
  const sheet = pdf.addPage([320, 420]);
  sheet.setMediaBox(-20, -25, 320, 420);
  sheet.setCropBox(20, 30, 220, 320);
  sheet.setRotation(lib.degrees(90));
  sheet.drawText('Visible', { x: 70, y: 160, size: 16 });
  sheet.drawText('Already clipped', { x: 20, y: 380, size: 13 });
  const field = pdf.getForm().createTextField('Drawing');
  field.addToPage(sheet, { x: 55, y: 110, width: 80, height: 22 });
  field.setText('R-001');
  const originalWidget = field.acroField.getWidgets()[0].getRectangle();
  const unrelated = pdf.addPage([287, 377]);
  const plans = applyPdfResizeAtOriginalScale(pdf, lib, {
    preset: 'Custom', customDimensions: { width: 400, height: 180 },
    strategy: 'center', orientation: 'landscape', pageIndices: [0],
  });
  expect(plans[0]).toMatchObject({ shift: { x: 40, y: -20 }, clipsVisibleArea: true });
  const result = await lib.PDFDocument.load(await pdf.save({ updateFieldAppearances: false }));
  expect(result.getPage(0).getMediaBox()).toEqual({ x: 40, y: -10, width: 180, height: 400 });
  expect(result.getPage(0).getCropBox()).toEqual(result.getPage(0).getMediaBox());
  expect(result.getPage(0).getRotation()).toEqual(sheet.getRotation());
  expect(result.getPage(1).getCropBox()).toEqual(unrelated.getCropBox());
  const outputField = result.getForm().getTextField('Drawing');
  expect(outputField.getText()).toBe('R-001');
  expect(outputField.acroField.getWidgets()[0].getRectangle()).toEqual(originalWidget);
});
