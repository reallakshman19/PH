import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function open(page: Page) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const p = pdf.addPage([500, 400]);
  p.drawLine({ start: { x: 40, y: 300 }, end: { x: 250, y: 300 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawLine({ start: { x: 350, y: 90 }, end: { x: 450, y: 90 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawText('REFERENCE LABEL ONLY', { x: 40, y: 220, size: 13 });
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'source-scene.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByTitle('Takeoff', { exact: true }).click();
  const port = page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
  return port;
}

test('reference and editable paths are separate and preview edits can be undone', async ({ page }) => {
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 1: 2 source paths');
  await expect(preview.getByRole('button', { name: 'PDF reference' })).toHaveAttribute('aria-pressed', 'true');
  const canvas = preview.getByTestId('source-cad-canvas');
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({ w: n.clientWidth, h: n.clientHeight }));
  const scale = Math.min(dims.w/500, dims.h/400);
  const pixels = () => canvas.evaluate((n: HTMLCanvasElement) => n.toDataURL());
  const source = await pixels();
  await preview.getByRole('button', { name: 'Paths only' }).click();
  const before = await pixels();
  expect(before).not.toBe(source);
  await canvas.click({ position: { x: 100*scale, y: 100*scale } });
  await expect(preview.getByTestId('source-cad-selected')).toBeVisible();
  await preview.getByRole('button', { name: 'Hide path' }).click();
  expect(await pixels()).not.toBe(before);
  await preview.getByRole('button', { name: 'Undo preview edit' }).click();
  expect(await pixels()).toBe(before);
  await preview.getByRole('button', { name: 'PDF reference' }).click();
  expect(await pixels()).toBe(source);
  await expect(port.getByTestId('vector-port-status')).toHaveText('CAD preview ready. No annotations were added.');
  await page.getByRole('button', { name: 'Return to 2D' }).click();
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});

test('Port Region reports geometry outside the selection and adds no annotations', async ({ page }) => {
  const port = await open(page);
  await port.getByTestId('port-region-vectors-btn').click();
  const roi = page.locator('[data-page="1"]').getByTestId('vector-roi-capture-layer');
  const box = await roi.boundingBox();
  if (!box) throw new Error('No selection overlay');
  await page.mouse.move(box.x + box.width*20/500, box.y+box.height*70/400);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width*270/500, box.y+box.height*135/400, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('source-cad-count')).toHaveText('Page 1 region: 1 source path');
  await expect(page.getByTestId('source-cad-receipt')).toContainText('1 outside selection');
  await expect(port.getByTestId('vector-port-status')).toContainText('No annotations were added');
});
