import { expect, test } from '@playwright/test';
import { engineeringTools, openCanvasCadSheet, openMtoTakeoff } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { buildTestPdf } from './fixtures/testPdf';

test('CAD grid, scale and function keys are isolated from normal PDF and MTO', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'drafting-separation.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(await buildTestPdf({ bodyLines: ['CAD sample'] })) });
  const pdf = page.getByRole('region', { name: 'Normal PDF', exact: true });
  await expect(pdf.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('tab', { name: 'Draw', exact: true }).click();
  await page.getByRole('button', { name: 'Arrow', exact: true }).click();
  await expect(pdf).toBeVisible();
  await expect(page.getByTestId('cad-drafting-toolbar')).toHaveCount(0);
  await expect(page.getByTestId('cad-continuous-modeling-hud')).toHaveCount(0);
  await expect((await engineeringTools(page)).getByRole('button', { name: 'CAD & Scale' })).toHaveCount(0);

  const sheet = await openCanvasCadSheet(page);
  const scale = sheet.getByTestId('drawing-scale-bar');
  const hud = sheet.getByTestId('cad-continuous-modeling-hud');
  await scale.getByRole('button').click();
  const calibration = page.getByRole('dialog', { name: 'Drawing Scale Calibration' });
  await calibration.getByRole('combobox', { name: 'Standard Scale Preset' }).selectOption('custom');
  await calibration.getByRole('spinbutton', { name: 'Scale Ratio (1:X)' }).fill('37');
  await calibration.getByRole('radio', { name: /Recalibrate measurements only/ }).check();
  await calibration.getByRole('button', { name: 'Apply Calibration' }).click();
  await expect(scale).toContainText('1:37');

  const gridMode = sheet.getByTestId('cad-grid-mode-btn');
  await gridMode.focus();
  await page.keyboard.press('F7');
  await expect(sheet.getByTestId('cad-grid-overlay')).toHaveCount(1);
  await expect(gridMode).toContainText(/ortho/i);
  await page.keyboard.press('F9');
  await expect(hud.getByTestId('hud-toggle-grid-snap')).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'Line', exact: true }).click();
  const draftingLayer = sheet.getByTestId('annotation-creation-hit-target');
  const scaled = (await draftingLayer.boundingBox())!.width / 612;
  await draftingLayer.click({ position: { x: 137 * scaled, y: 177 * scaled } });
  await draftingLayer.click({ position: { x: 244 * scaled, y: 214 * scaled } });
  const segment = sheet.locator('[data-annotation-type="dimension"] line[stroke="transparent"]');
  await expect(segment).toHaveCount(1);
  const dx = Number(await segment.getAttribute('x2')) - Number(await segment.getAttribute('x1'));
  const dy = Number(await segment.getAttribute('y2')) - Number(await segment.getAttribute('y1'));
  expect(dx / scaled).toBeCloseTo(100, 1);
  expect(dy / scaled).toBeCloseTo(40, 1);
  await expect(sheet.getByTestId('dimension-readout')).toContainText('1,406 mm');
  await gridMode.click();
  await expect(sheet.getByTestId('cad-isoplane-btn')).toContainText(/iso all/i);
  await page.keyboard.press('F5');
  await expect(sheet.getByTestId('cad-isoplane-btn')).toContainText(/iso top/i);
  await page.keyboard.press('F3');
  await expect(hud.getByTestId('hud-toggle-osnap')).toHaveAttribute('aria-pressed', 'false');

  await sheet.getByRole('button', { name: 'Back to Canvas' }).click();
  await expect(page.getByRole('region', { name: 'Canvas V3 workspace' })).toBeVisible();
  await expect(page.getByTestId('cad-drafting-toolbar')).toHaveCount(0);
  await expect(page.getByTestId('cad-grid-overlay')).toHaveCount(0);
  const reopened = await openCanvasCadSheet(page);
  await expect(reopened.getByTestId('drawing-scale-bar')).toContainText('1:37');
  await expect(reopened.getByTestId('cad-isoplane-btn')).toContainText(/iso top/i);
  await reopened.getByRole('button', { name: 'Exit to PDF' }).click();
  await expect(pdf).toBeVisible();
  await expect(page.getByTestId('drawing-scale-bar')).toHaveCount(0);
  await expect(page.getByTestId('cad-grid-overlay')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Draw', exact: true }).click();
  await page.getByRole('button', { name: 'Arrow', exact: true }).click();
  const normalLayer = pdf.getByTestId('annotation-creation-hit-target');
  const normalScale = (await normalLayer.boundingBox())!.width / 612;
  await normalLayer.click({ position: { x: 317 * normalScale, y: 188 * normalScale } });
  await normalLayer.click({ position: { x: 411 * normalScale, y: 225 * normalScale } });
  const normalArrow = pdf.locator('[data-page="1"] line[marker-end]');
  await expect(normalArrow).toHaveCount(1);
  const normalDy = Number(await normalArrow.getAttribute('y2')) - Number(await normalArrow.getAttribute('y1'));
  expect(Math.abs(normalDy / normalScale - 37)).toBeLessThan(1.5);
  await expect(page.getByTestId('cad-drafting-toolbar')).toHaveCount(0);
  await openMtoTakeoff(page);
  await expect(page.getByRole('region', { name: 'MTO Takeoff' })).toBeVisible();
  await expect(page.getByTestId('cad-drafting-toolbar')).toHaveCount(0);
});

test('CAD & Scale is reachable through Engg on a narrow viewport and exits cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'narrow-drafting.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(await buildTestPdf({ bodyLines: ['Narrow PDF'] })) });
  const sheet = await openCanvasCadSheet(page);
  await expect(sheet.getByTestId('drawing-scale-bar')).toBeVisible();
  await sheet.getByRole('button', { name: 'Exit to PDF' }).click();
  await expect(page.getByRole('region', { name: 'Normal PDF', exact: true })).toBeVisible();
  await expect(page.getByTestId('cad-continuous-modeling-hud')).toHaveCount(0);
});
