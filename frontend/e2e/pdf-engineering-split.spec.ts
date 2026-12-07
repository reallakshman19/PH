import { openCanvasPdfTools, openMtoTakeoff } from './fixtures/enggTools';
import { test, expect, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function openDrawing(page: Page) {
  await stubNativeFilePickers(page);
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([400, 360]);
  sheet.drawText('PRINTED DIMENSION 675 mm', { x: 32, y: 315, size: 14 });
  sheet.drawLine({ start: { x: 60, y: 220 }, end: { x: 250, y: 220 }, thickness: 2, color: rgb(0,0,0) });
  doc.addPage([400, 360]).drawText('SECOND DRAWING', { x: 32, y: 315 });
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'split-drawing.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}

test('desktop MTO is beside the original PDF, not over it, and generated pipe labels stay out of the PDF', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1040 });
  await openDrawing(page);
  const pdf = page.getByRole('region', { name: 'Normal PDF' });
  const engineering = page.getByRole('region', { name: 'MTO Takeoff', exact: true });
  const viewport = pdf.getByRole('region', { name: 'PDF viewport' });
  const state = () => viewport.evaluate(node => ({ scrollX: node.scrollLeft, scrollY: node.scrollTop,
    page: node.querySelector('[data-page]')?.getAttribute('data-page') }));
  await expect(page.getByRole('heading', { name: 'Inspector', exact: true })).toBeVisible();
  await expect(page.getByTitle('Takeoff', { exact: true })).toHaveCount(0);
  const before = await state();
  await openMtoTakeoff(page);
  await expect(engineering.getByTestId('takeoff-inspector-tab')).toBeVisible();
  await expect(engineering.getByTestId('pdf-vector-port-panel')).toHaveCount(0);
  await expect(viewport).toBeVisible();
  expect(await state()).toEqual(before);
  const left = await pdf.boundingBox(), right = await engineering.boundingBox();
  expect(left && right && left.x + left.width <= right.x).toBe(true);
  const divider = page.getByRole('separator', { name: /Resize PDF and (?:Canvas|MTO) panes/ });
  await expect(divider).toBeVisible();
  await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '52');
  expect((await pdf.boundingBox())!.width).toBeLessThan(left!.width);
  await expect(pdf.locator('[data-engineering-label]')).toHaveCount(0);
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);

  // Leaving MTO for Canvas hides the live PDF until Back; a port creates no PDF annotations.
  const canvas = await openCanvasPdfTools(page);
  const port = canvas.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button', { name: 'Pipe Runs', exact: true }).click();
  await port.getByTestId('port-page-vectors-btn').click();
  await expect(canvas.getByTestId('piping-3d-viewer')).toBeVisible();
  await expect(engineering).toHaveCount(0);
  await expect(viewport).toBeHidden();
  await expect(divider).toHaveCount(0);
  await canvas.getByRole('button', { name: 'Back to PDF', exact: true }).click();
  await expect(canvas).toHaveCount(0);
  await expect(viewport).toBeVisible();
  await expect(pdf.locator('[data-annotation-type="perimeter-takeoff"]')).toHaveCount(0);
  await expect(pdf.locator('[data-engineering-label]')).toHaveCount(0);
  expect(await state()).toEqual(before);
});

test('narrow layout switches panes without covering an interactive PDF', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 860 });
  await openDrawing(page);
  const pdf = page.getByRole('region', { name: 'Normal PDF' });
  const engineering = page.getByRole('region', { name: 'MTO Takeoff', exact: true });
  await openMtoTakeoff(page);
  await expect(engineering.getByTestId('takeoff-inspector-tab')).toBeVisible();
  await expect(pdf).toBeHidden();
  await engineering.getByRole('button', { name: 'Show Normal PDF' }).click();
  await expect(pdf.getByRole('region', { name: 'PDF viewport' })).toBeVisible();
  await expect(engineering).toBeHidden();
  await pdf.getByRole('button', { name: 'Show MTO Takeoff' }).click();
  await expect(engineering).toBeVisible();
  await engineering.getByRole('button', { name: 'Close MTO Takeoff' }).click();
  await expect(pdf).toBeVisible();
  await expect(engineering).toHaveCount(0);
});
