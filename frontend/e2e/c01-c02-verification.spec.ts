import { openEngineeringWorkspaceTools, openEnggTools } from './fixtures/enggTools';
import { expandRegionTools } from './fixtures/sourceRegionSelection';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('C01/C02 Engineering V3 renders native content, supports 3D extrusion, calibrated measure, and Locate on PDF', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await stubNativeFilePickers(page);

  const doc = await PDFDocument.create();
  const sheet = doc.addPage([500, 400]);
  // Connected non-hardcoded 0.9 pt piping network
  sheet.drawLine({ start: { x: 60, y: 300 }, end: { x: 200, y: 300 }, color: rgb(0, 0, 0), thickness: 0.9 });
  sheet.drawLine({ start: { x: 200, y: 300 }, end: { x: 200, y: 180 }, color: rgb(0, 0, 0), thickness: 0.9 });
  sheet.drawLine({ start: { x: 200, y: 180 }, end: { x: 340, y: 180 }, color: rgb(0, 0, 0), thickness: 0.9 });
  // Thin 0.35 pt drafting clutter lines kept in source paths
  for (let i = 0; i < 8; i++) {
    sheet.drawLine({ start: { x: 60, y: 60 + i * 10 }, end: { x: 340, y: 60 + i * 10 }, color: rgb(0.4, 0.4, 0.4), thickness: 0.35 });
  }
  sheet.drawText('LINE-100', { x: 100, y: 315, size: 11 });

  const bytes = Buffer.from(await doc.save());
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'c01-c02.pdf', mimeType: 'application/pdf', buffer: bytes });

  const normal = page.getByRole('region', { name: 'Normal PDF' });
  await expect(normal.locator('[data-page="1"] canvas').first()).toBeVisible();

  await (await openEngineeringWorkspaceTools(page)).getByRole('button', { name: 'Open Canvas & MTO', exact: true }).click();
  const engineering = page.getByRole('region', { name: 'Canvas and MTO' });
  await engineering.getByRole('button', { name: 'Source Regions', exact: true }).click();
  const regions = engineering.getByRole('region', { name: 'Source Regions' });
  await expect(regions.getByLabel('Read-only PDF source page 1')).toBeVisible();

  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button', { name: 'Engineering V3 · whole page', exact: true }).click();
  const v3 = page.getByRole('region', { name: 'Engineering V3 workspace' });
  await expect(v3).toBeVisible();

  // Select Piping purpose and reconstruct; verify adaptive clustering picks the 3-segment 0.9 pt pipe network cleanly
  await v3.getByLabel('Purpose', { exact: true }).selectOption('piping');
  await v3.getByRole('button', { name: 'Reconstruct', exact: true }).click();
  await expect(v3.getByText(/3 routes · .* components/)).toBeVisible({ timeout: 15000 });

  // Draw a native rectangle and import text content in V3 Native CAD
  await v3.getByRole('button', { name: 'Native CAD', exact: true }).click();
  const nativePreview = v3.getByTestId('source-cad-preview');
  await expect(nativePreview).toBeVisible({ timeout: 15000 });
  await nativePreview.getByRole('button', { name: 'Edit paths', exact: true }).click();
  await nativePreview.getByText('Import from PDF', { exact: true }).click();
  const importBtn = nativePreview.getByRole('button', { name: /Import existing text \/ tables/ });
  if (await importBtn.isEnabled()) {
    await importBtn.click();
  }
  await nativePreview.getByText('Draw shapes', { exact: true }).click();
  await nativePreview.getByRole('button', { name: 'rectangle', exact: true }).click();
  const nativeCanvas = nativePreview.getByTestId('source-cad-canvas');
  const nBox = (await nativeCanvas.boundingBox())!;
  await nativeCanvas.click({ position: { x: nBox.width * 0.2, y: nBox.height * 0.2 } });
  await nativeCanvas.click({ position: { x: nBox.width * 0.35, y: nBox.height * 0.35 } });
  await expect(nativePreview.getByRole('button', { name: 'Extrude selected profile in 3D' })).toBeEnabled();

  // Return to Engineering routes tab: closed native rectangle remains selectable & extrudable from V3 too!
  await v3.getByRole('button', { name: 'Engineering routes', exact: true }).click();
  const v3Extrude = v3.getByRole('button', { name: 'Extrude selected profile in 3D' });
  await expect(v3Extrude).toBeVisible();
  await v3Extrude.click();
  const extrusionRegion = v3.getByRole('region', { name: 'Native CAD extrusion' });
  await expect(extrusionRegion).toBeVisible({ timeout: 15000 });
  await expect(extrusionRegion.getByTestId('dock-3d-canvas')).toBeVisible({ timeout: 15000 });
  await extrusionRegion.getByRole('button', { name: 'Back to 2D drawing' }).click();
  await expect(extrusionRegion).toHaveCount(0);

  // Calibrated measurement tool + undoable calibration
  const scaleInput = v3.getByLabel('Scale mm/pt');
  const projectTools = v3.getByText('Project tools', { exact: true });
  const openProject = v3.getByRole('button', { name: 'Open V3 project', exact: true });
  await expect(openProject).toBeHidden();
  await projectTools.focus();
  await page.keyboard.press('Enter');
  await expect(openProject).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(openProject).toBeHidden();
  await expect(scaleInput).toBeHidden();
  await v3.getByText('Scale and alignment', { exact: true }).click();
  await scaleInput.fill('2');
  await scaleInput.blur();
  await v3.getByRole('button', { name: 'Measure distance', exact: true }).click();
  const v3Canvas = v3.getByLabel('Engineering V3 drawing');
  const cBox = (await v3Canvas.boundingBox())!;
  await v3Canvas.click({ position: { x: cBox.width * 0.25, y: cBox.height * 0.5 } });
  await v3Canvas.click({ position: { x: cBox.width * 0.55, y: cBox.height * 0.5 } });
  await expect(v3.getByTestId('v3-measured-distance')).toContainText('Real:');

  // Undo calibration restores blank scale input
  await v3.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(scaleInput).toHaveValue('');
  await v3.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(scaleInput).toHaveValue('2');

  // Locate on PDF jumps to source location on Normal PDF pane
  await v3.getByRole('button', { name: 'select', exact: true }).click();
  const routeSelect = v3.getByRole('combobox', { name: 'Route', exact: true });
  await expect(routeSelect.locator('option')).toHaveCount(4);
  await routeSelect.selectOption({ index: 1 });
  const locateBtn = v3.getByRole('button', { name: 'Locate on PDF', exact: true });
  await expect(locateBtn).toBeEnabled();
  await locateBtn.click();
  await expect(normal.locator('[data-page="1"]').getByTestId('cad-source-location')).toBeVisible({ timeout: 10000 });
  await expect(normal.locator('[data-annotation-type]')).toHaveCount(0);
});

test('C01 V3 is the standalone editor and reopens legacy native JSON without an editor switch', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');

  await page.getByRole('button', { name: 'New Blank Document', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: 'Canvas / 3D Canvas' }).click();
  await dialog.getByRole('button', { name: 'Create Canvas' }).click();

  const workspace = page.getByRole('region', { name: 'Standalone CAD workspace' });
  await expect(workspace).toBeVisible();
  await workspace.getByText('Draw shapes', { exact: true }).click();
  await workspace.getByRole('button', { name: 'rectangle', exact: true }).click();
  const canvas = workspace.getByTestId('source-cad-canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width * 0.2, y: box.height * 0.2 } });
  await canvas.click({ position: { x: box.width * 0.35, y: box.height * 0.35 } });
  await expect(workspace.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');

  // Export legacy standalone CAD JSON
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    workspace.getByRole('button', { name: 'Export native CAD JSON' }).click(),
  ]);
  const legacyJson = Buffer.from(await readFile(await dl.path(), 'utf8'));

  const v3Standalone = page.getByRole('region', { name: 'Standalone Engineering V3' });
  await expect(v3Standalone).toBeVisible();
  await expect(page.getByRole('button', { name: 'Legacy CAD', exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(v3Standalone.getByTestId('source-cad-project-count')).toContainText('0 CAD edits');
  await page.keyboard.press('Control+Shift+z');
  await expect(v3Standalone.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  const [savedViaShortcut] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(savedViaShortcut.suggestedFilename()).toMatch(/[.]v3[.]zip$/);
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await reopened.goto('./');
    await openEnggTools(reopened);
    await reopened.getByLabel('Open CAD drawing file').setInputFiles({
      name: 'legacy-drawing.pdfhub.cad.json', mimeType: 'application/json', buffer: legacyJson,
    });
    const canvasV3 = reopened.getByRole('region', { name: 'Standalone Engineering V3' });
    await expect(canvasV3).toBeVisible();
    await expect(canvasV3.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
  } finally { await fresh.close(); }

});
