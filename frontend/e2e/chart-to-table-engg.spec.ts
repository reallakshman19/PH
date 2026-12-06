import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { openEnggTools } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function start(page: Page) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([400, 320]);
  sheet.drawLine({ start: { x: 65, y: 65 }, end: { x: 345, y: 65 }, thickness: 1 });
  sheet.drawLine({ start: { x: 65, y: 65 }, end: { x: 65, y: 260 }, thickness: 1 });
  sheet.drawLine({ start: { x: 65, y: 65 }, end: { x: 345, y: 260 }, thickness: 2, color: rgb(.08, .32, .8) });
  const original = Buffer.from(await pdf.save());
  await page.goto('./');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await picker.setFiles({ name: 'Engg chart source.pdf', mimeType: 'application/pdf', buffer: original });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  const tools = await openEnggTools(page);
  const trigger = tools.getByRole('button', { name: 'Chart to Table', exact: true });
  await trigger.click();
  await expect(page.getByRole('heading', { name: /Chart to Table: drag around the chart and axes/ })).toBeVisible();
  return { original, trigger };
}

test('Engg Chart to Table preserves a real chart crop, CSV values, and the editable Writer table', async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 1080 });
  const { original, trigger } = await start(page);
  const crop = page.getByTestId('guided-crop-page-1');
  await expect(crop).toBeVisible();
  const rect = (await crop.boundingBox())!;
  await page.mouse.move(rect.x + rect.width * .12, rect.y + rect.height * .15);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .9, rect.y + rect.height * .85, { steps: 8 });
  await page.mouse.up();
  const dock = page.getByRole('complementary', { name: 'Engineering tool panel' });
  const chart = dock.getByTestId('chart-to-table-workspace');
  await expect(chart.getByAltText('Original chart crop')).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('region', { name: 'Normal PDF' })).toBeVisible();

  const svg = chart.locator('svg[aria-label="Chart point selection"]');
  async function pick(x: number, y: number) {
    await svg.scrollIntoViewIfNeeded();
    const size = (await svg.boundingBox())!;
    await svg.click({ position: { x: x * size.width, y: y * size.height } });
  }
  for (const [buttonName, x, y, inputLabel, value] of [
    ['Pick X1', .2, .8, 'X anchor 1 value', '0'], ['Pick X2', .8, .8, 'X anchor 2 value', '100'],
    ['Pick Y1', .2, .8, 'Y anchor 1 value', '0'], ['Pick Y2', .2, .2, 'Y anchor 2 value', '100'],
  ] as const) {
    await chart.getByRole('button', { name: buttonName, exact: true }).click();
    await pick(x, y);
    await chart.getByLabel(inputLabel, { exact: true }).fill(value);
  }
  await chart.getByRole('button', { name: 'Add data points', exact: true }).click();
  await pick(.5, .5);
  const x = chart.getByLabel('X value for point 1', { exact: true });
  const y = chart.getByLabel('Y value for point 1', { exact: true });
  const size = (await svg.boundingBox())!;
  const tolerance = 200 / (.6 * Math.min(size.width, size.height));
  expect(Math.abs(Number(await x.inputValue()) - 50)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(Number(await y.inputValue()) - 50)).toBeLessThanOrEqual(tolerance);
  await x.fill('1234567890.12345');
  await y.fill('0.123456789012345');
  await chart.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(y).not.toHaveValue('0.123456789012345');
  await chart.getByRole('button', { name: 'Redo', exact: true }).click();
  await dock.getByRole('button', { name: 'Collapse engineering panel' }).click();
  await expect(chart).toBeHidden();
  await dock.getByRole('button', { name: 'Expand engineering panel' }).click();
  await expect(y).toHaveValue('0.123456789012345');

  const [csv] = await Promise.all([page.waitForEvent('download'), chart.getByRole('button', { name: 'CSV', exact: true }).click()]);
  expect(await readFile(await csv.path(), 'utf8')).toContain('1234567890.12345,0.123456789012345');
  await chart.getByRole('button', { name: 'Insert into Writer', exact: true }).click();
  await expect(chart.getByText('Editable chart table inserted into Writer.')).toBeVisible();
  await dock.getByRole('button', { name: 'Back to PDF', exact: true }).click();
  await expect(trigger).toBeFocused();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();

  const [project] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project', exact: true }).click()]);
  const zip = await JSZip.loadAsync(await readFile(await project.path()));
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(original);
  const elements = JSON.parse(await zip.file('writer-elements.json')!.async('text'));
  const regions = JSON.parse(await zip.file('ocr/regions.json')!.async('text'));
  expect(elements[0].tableData.rows[0].cells.slice(1, 3).map((cell: { text: string }) => cell.text))
    .toEqual(['1234567890.12345', '0.123456789012345']);
  expect(regions).toHaveLength(1);
  expect(regions[0].chartDraft.samples[0]).toMatchObject({ overrideX: '1234567890.12345', overrideY: '0.123456789012345' });
});

test.describe('phone-width Chart to Table', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  test('Engg can start and cancel the chart workflow on a narrow screen', async ({ page }) => {
    await start(page);
    await expect(page.getByTestId('guided-crop-page-1')).toBeVisible();
    await page.getByRole('region', { name: 'Select PDF area' }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByTestId('guided-crop-page-1')).toHaveCount(0);
  });
});
