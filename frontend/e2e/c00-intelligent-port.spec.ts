import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function drawBox(page: Page, locator: ReturnType<Page['locator']>, x0: number, y0: number, x1: number, y1: number) {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1, { steps: 4 });
  await page.mouse.up();
}

test('C00 intelligent Port Region UI, group links, batch port, and fresh-profile ZIP reopen', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1650, height: 1200 });
  await stubNativeFilePickers(page);

  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 420]);
  // Piping ISO thick lines
  p.drawLine({ start: { x: 60, y: 300 }, end: { x: 260, y: 300 }, thickness: 3, color: rgb(0, 0, 0) });
  p.drawLine({ start: { x: 260, y: 300 }, end: { x: 260, y: 180 }, thickness: 3, color: rgb(0, 0, 0) });
  // Thin distractor line inside exclusion box
  p.drawLine({ start: { x: 140, y: 260 }, end: { x: 200, y: 260 }, thickness: 1, color: rgb(0.4, 0.4, 0.4) });
  const pdfBytes = Buffer.from(await doc.save());

  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'c00-iso.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
  const normalPdf = page.getByRole('region', { name: 'Normal PDF' });
  await expect(normalPdf.locator('[data-page="1"] canvas').first()).toBeVisible();

  await normalPdf.getByRole('button', { name: 'Open Canvas & MTO' }).click();
  await page.getByRole('button', { name: 'Source Regions', exact: true }).click();
  const regions = page.getByRole('region', { name: 'Source Regions', exact: true });
  await expect(regions.getByTestId('source-region-page')).toBeVisible();

  // 1) Draw Piping ISO region with explicit Purpose & Advanced settings
  await regions.getByRole('button', { name: 'New rectangle' }).click();
  await drawBox(page, regions.getByTestId('source-region-page'), 0.05, 0.1, 0.65, 0.75);
  await regions.getByLabel('Name', { exact: true }).fill('Main ISO-01');
  await regions.getByLabel('Purpose', { exact: true }).selectOption('piping');
  await regions.getByLabel('View', { exact: true }).selectOption('isometric');
  await regions.getByLabel('Representation', { exact: true }).selectOption('thick-line');
  await regions.getByText('Advanced settings', { exact: true }).click();
  await regions.getByLabel('NTS Auto Join (sheet mm)', { exact: true }).fill('35');
  await regions.getByRole('button', { name: 'Save region', exact: true }).click();
  await expect(regions.getByRole('button', { name: 'Main ISO-01', exact: true })).toBeVisible();

  // 2) Draw Exclusion region inside Main ISO-01
  await regions.getByRole('button', { name: 'New rectangle' }).click();
  await drawBox(page, regions.getByTestId('source-region-page'), 0.2, 0.3, 0.38, 0.48);
  await regions.getByLabel('Name', { exact: true }).fill('TitleBlock Mask');
  await regions.getByLabel('Purpose', { exact: true }).selectOption('exclusion');
  await regions.getByLabel('Parent region', { exact: true }).selectOption({ label: 'Main ISO-01' });
  await regions.getByRole('button', { name: 'Save region', exact: true }).click();
  await expect(regions.getByRole('button', { name: 'TitleBlock Mask', exact: true })).toBeVisible();

  // 3) Re-select Main ISO-01, create Recognition Group ISO-01, link Exclusion, and Port Selected Regions
  await regions.getByRole('button', { name: 'Main ISO-01', exact: true }).click();
  await regions.getByText('Recognition group & related regions', { exact: true }).click();
  await regions.getByPlaceholder('New group name (e.g. ISO-01)').fill('ISO-01');
  await regions.getByRole('button', { name: 'Create group', exact: true }).click();
  await expect(regions.getByText(/Created group "ISO-01"/)).toBeVisible();
  await regions.getByRole('button', { name: 'Save region', exact: true }).click();

  await regions.getByRole('button', { name: 'Select All', exact: true }).click();
  await regions.getByRole('button', { name: 'Port Selected Regions', exact: true }).click();
  await expect(regions.getByText(/Ported 2 region\(s\)/)).toBeVisible({ timeout: 20_000 });

  // 4) Port Region directly opens Engineering V3 Workspace with saved ISO routes
  await regions.getByRole('button', { name: 'Main ISO-01', exact: true }).click();
  await regions.getByRole('button', { name: 'Port Region', exact: true }).click();
  const v3 = page.getByRole('region', { name: 'Engineering V3 workspace' });
  await expect(v3).toBeVisible({ timeout: 20_000 });
  await expect(v3.getByText(/\d+ routes · \d+ components/)).toBeVisible({ timeout: 20_000 });
  await v3.getByRole('button', { name: 'select', exact: true }).click();
  await v3.getByRole('combobox', { name: 'Route', exact: true }).selectOption({ index: 1 });
  const routeLength = v3.getByRole('spinbutton', { name: 'Length mm', exact: true });
  await routeLength.fill('1550');
  await routeLength.blur();
  await expect(v3.getByText('Saved locally')).toBeVisible();
  await v3.getByRole('button', { name: 'Back to Source Regions' }).click();

  // Re-porting the selected regions must retain operator-written engineering values.
  await regions.getByRole('button', { name: 'Port Selected Regions', exact: true }).click();
  await expect(regions.getByText(/Ported 2 region\(s\)/)).toBeVisible({ timeout: 20_000 });
  await regions.getByRole('button', { name: 'Main ISO-01', exact: true }).click();
  // Draft settings change the object identity but not the region identity.
  await regions.getByText('Advanced settings', { exact: true }).click();
  await regions.getByLabel('NTS Auto Join (sheet mm)', { exact: true }).fill('36');
  await expect(regions.getByRole('button', { name: 'Reprocess Region', exact: true })).toBeEnabled();
  await regions.getByLabel('NTS Auto Join (sheet mm)', { exact: true }).fill('35');
  await regions.getByRole('button', { name: 'Reprocess Region', exact: true }).click();
  await expect(v3.getByText(/\d+ reconstructed routes/)).toBeVisible({ timeout: 20_000 });
  await v3.getByRole('button', { name: 'select', exact: true }).click();
  await v3.getByRole('combobox', { name: 'Route', exact: true }).selectOption({ index: 1 });
  await expect(routeLength).toHaveValue('1550');
  await v3.getByRole('button', { name: 'Back to Source Regions' }).click();

  // 5) Save Project ZIP & reopen in a clean browser context (C00-T11 / C00-T23)
  await page.getByRole('tab', { name: 'Write' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project', exact: true }).click(),
  ]);
  const path = await download.path();
  const archive = await readFile(path!);

  const cleanContext = await browser.newContext();
  const reopened = await cleanContext.newPage();
  try {
    await reopened.setViewportSize({ width: 1650, height: 1200 });
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab', { name: 'Write' }).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'c00-roundtrip.pdfhub.zip',
      mimeType: 'application/zip',
      buffer: archive,
    });
    const reopenedPdf = reopened.getByRole('region', { name: 'Normal PDF' });
    await expect(reopenedPdf.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 20_000 });
    await reopenedPdf.getByRole('button', { name: 'Open Canvas & MTO' }).click();
    await reopened.getByRole('button', { name: 'Source Regions', exact: true }).click();
    const reopenedRegions = reopened.getByRole('region', { name: 'Source Regions', exact: true });
    await reopenedRegions.getByRole('button', { name: 'Main ISO-01', exact: true }).click();
    await expect(reopenedRegions.getByLabel('Purpose', { exact: true })).toHaveValue('piping');
    await reopenedRegions.getByText('Advanced settings', { exact: true }).click();
    await expect(reopenedRegions.getByLabel('NTS Auto Join (sheet mm)', { exact: true })).toHaveValue('35');
    await reopenedRegions.getByText('Recognition group & related regions', { exact: true }).click();
    await expect(reopenedRegions.getByLabel('Group', { exact: true })).toContainText('ISO-01');
  } finally {
    await cleanContext.close();
  }
});


test('single Port Region reads linked dimensions outside the primary crop', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1650, height: 1200 });
  await stubNativeFilePickers(page);
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 420]);
  const line = (x0: number, y0: number, x1: number, y1: number, thickness: number) =>
    sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: rgb(0, 0, 0) });
  line(80, 240, 280, 240, 3);
  line(80, 270, 280, 270, 0.35);
  line(80, 240, 80, 274, 0.35);
  line(280, 240, 280, 274, 0.35);
  sheet.drawText('1200 mm', { x: 158, y: 271, size: 9 });

  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'linked-dimension.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  const normalPdf = page.getByRole('region', { name: 'Normal PDF' });
  await expect(normalPdf.locator('[data-page="1"] canvas').first()).toBeVisible();
  await normalPdf.getByRole('button', { name: 'Open Canvas & MTO' }).click();
  await page.getByRole('button', { name: 'Source Regions', exact: true }).click();
  const regions = page.getByRole('region', { name: 'Source Regions', exact: true });
  const sourcePage = regions.getByTestId('source-region-page');
  await expect(sourcePage).toBeVisible();

  await regions.getByRole('button', { name: 'New rectangle' }).click();
  await drawBox(page, sourcePage, 0.09, 0.412, 0.53, 0.55);
  await regions.getByLabel('Name', { exact: true }).fill('Pipe section');
  await regions.getByLabel('Purpose', { exact: true }).selectOption('piping');
  await regions.getByLabel('Representation', { exact: true }).selectOption('thick-line');
  await regions.getByLabel('Recognition source', { exact: true }).selectOption('native');
  await regions.getByRole('button', { name: 'Save region', exact: true }).click();

  await regions.getByRole('button', { name: 'New rectangle' }).click();
  await drawBox(page, sourcePage, 0.08, 0.29, 0.55, 0.44);
  await regions.getByLabel('Name', { exact: true }).fill('Dimension witnesses');
  await regions.getByLabel('Purpose', { exact: true }).selectOption('dimensions');
  await regions.getByLabel('Recognition source', { exact: true }).selectOption('native');
  await regions.getByRole('button', { name: 'Save region', exact: true }).click();

  await regions.getByRole('button', { name: 'Pipe section', exact: true }).click();
  await regions.getByText('Recognition group & related regions', { exact: true }).click();
  await regions.getByLabel('Relation role', { exact: true }).selectOption('dimensions');
  await regions.getByLabel('Dimension witnesses (p.1)', { exact: true }).check();
  await regions.getByRole('button', { name: 'Port Region', exact: true }).click();

  const v3 = page.getByRole('region', { name: 'Engineering V3 workspace' });
  await expect(v3.getByText(/1 routes · \d+ components/)).toBeVisible({ timeout: 20_000 });
  await v3.getByRole('button', { name: 'select', exact: true }).click();
  await v3.getByRole('combobox', { name: 'Route', exact: true }).selectOption({ index: 1 });
  await expect(v3.getByRole('spinbutton', { name: 'Length mm', exact: true })).toHaveValue('1200');
});
