import { expect, test } from '@playwright/test';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 } });

test('page thumbnails show the same annotation direction, color and original artwork as the PDF', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([430, 580]);
  sheet.setCropBox(20, 30, 380, 510);
  sheet.setRotation(degrees(90));
  sheet.drawText('Test drawing');
  pdf.addPage([350, 450]).drawText('Unaffected second page');
  const appearance = pdf.context.register(pdf.context.flateStream(
    '0 0.6 0 rg 15 5 90 35 re f 0.9 0.1 0.1 RG 6 w 0 0 m 20 20 l S',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 50], Resources: {} },
  ));
  const refs = [
    pdf.context.obj({
      Type: 'Annot', Subtype: 'Line', P: sheet.ref,
      NM: PDFString.of('blue-arrow'),
      PDFHubType: PDFString.of('arrow'),
      Rect: [55, 145, 250, 330], L: [240, 155, 65, 320], LE: ['None', 'ClosedArrow'],
      C: [0, 0.25, 0.95], BS: { W: 5, S: 'S' },
    }),
    pdf.context.obj({
      Type: 'Annot', Subtype: 'FreeText', IT: 'FreeTextCallout',
      NM: PDFString.of('source-artwork'), P: sheet.ref, Rect: [75, 385, 195, 435],
      RD: [15, 5, 0, 5], CL: [75, 385, 95, 405, 105, 405],
      Contents: PDFString.of('Source callout'), DA: PDFString.of('/Helv 10 Tf 0 g'),
      AP: { N: appearance },
    }),
  ].map((obj) => pdf.context.register(obj));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj(refs));

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'thumbnail-markup.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  const card = page.getByRole('button', { name: 'Page 1', exact: true });
  const overlay = page.getByTestId('thumbnail-overlay-page-1');
  await expect(card.getByRole('img')).toBeVisible();
  await expect(overlay).toHaveAttribute('inert', '');
  const line = overlay.locator('line[marker-end]');
  const fullLine = page.locator('[data-page="1"] line[marker-end]');
  await expect(line).toHaveCount(1);
  await expect(fullLine).toHaveCount(1);
  expect(await line.getAttribute('stroke')).toBe(await fullLine.getAttribute('stroke'));
  expect(await line.getAttribute('marker-end')).not.toBe(await fullLine.getAttribute('marker-end'));
  const direction = async (candidate: typeof line) => candidate.evaluate(el => {
    const value = (name: string) => Number(el.getAttribute(name));
    return [Math.sign(value('x2') - value('x1')), Math.sign(value('y2') - value('y1'))];
  });
  expect(await direction(line)).toEqual(await direction(fullLine));
  const native = overlay.locator('[data-thumbnail-annotation="callout"] img');
  await expect(native).toHaveAttribute('src', /^data:image\/png/);
  await expect(page.locator('[data-native-annotation-id="source-artwork"] [data-native-annotation-hit-target]')).toHaveCount(1);
  await expect(overlay.locator('[data-native-annotation-hit-target]')).toHaveCount(0);
  await expect(page.getByTestId('thumbnail-overlay-page-2')).toHaveCount(0);
  await page.getByRole('button', { name: 'Page 2', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Page 2', exact: true })).toHaveAttribute('aria-current', 'page');
});
