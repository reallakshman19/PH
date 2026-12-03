import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const canvas = (page: Page) => page.getByTestId('workspace-3d-canvas-container');
const panel = (page: Page) => canvas(page).getByRole('region', { name: 'NTS Auto Join' });

test('NTS Auto Join uses the PDF sheet gap, supports batch undo, and restores review-only joins from ZIP', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 400]);
  for (const [left, right] of [[40, 150], [162, 270]]) {
    sheet.drawLine({ start: { x: left, y: 260 }, end: { x: right, y: 260 }, color: rgb(0, 0, 0), thickness: 2 });
  }
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name:'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'nts-join.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByTitle('Takeoff', { exact: true }).click();
  const takeoff = page.getByTestId('pdf-vector-port-panel');
  await takeoff.getByRole('button', { name:'Pipe Runs', exact: true }).click();
  await takeoff.getByTestId('port-page-vectors-btn').click();
  await expect(canvas(page)).toBeVisible();
  await canvas(page).getByRole('button', { name: 'Return to 2D' }).click();
  const runs = page.locator('[data-page="1"] [data-annotation-type="perimeter-takeoff"]');
  await expect(runs).toHaveCount(2);
  for (const x of [95, 216]) {
    const pageSurface = page.locator('[data-page="1"] canvas').first();
    const box = await pageSurface.boundingBox();
    if (!box) throw new Error('Source page is not visible');
    await page.mouse.click(box.x + box.width * x / 500, box.y + box.height * 140 / 400);
    await page.getByTitle('Properties', { exact: true }).click();
    const tag = page.getByLabel('Branch / Line Tag', { exact: true });
    await tag.fill('NTS-P-101');
    await expect(tag).toHaveValue('NTS-P-101');
    const bore = page.getByLabel('Bore (mm)', { exact: true });
    await bore.fill('80');
    await bore.press('Tab');
    await expect(bore).toHaveValue('80');
  }
  await page.getByRole('button', { name: '3D Canvas', exact: true }).click();
  await canvas(page).getByRole('button', { name: 'Auto Join', exact: true }).click();
  const feature = panel(page), tolerance = feature.getByLabel('Sheet tolerance in millimetres');
  await expect(tolerance).toHaveValue('6');
  await tolerance.fill('7');
  const preview = feature.getByRole('button', { name: 'Preview joins' });
  await expect(preview).toBeDisabled();
  await tolerance.fill('4');
  await preview.click();
  await expect(feature).toContainText('No eligible gaps');
  await tolerance.fill('6');
  await preview.click();
  await expect(feature).toContainText('1 ready; 0 held');
  await expect(feature.getByTestId('nts-join-candidate')).toContainText('4.233 mm');
  await feature.getByRole('button', { name: 'Highlight 1' }).click();
  await expect(canvas(page).getByTestId('nts-join-highlight')).toHaveCount(1);
  const apply = async () => {
    await feature.getByRole('checkbox', { name: 'Select join 1', exact: true }).check();
    await feature.getByRole('button', { name: 'Apply checked', exact: true }).click();
  };
  await apply();
  await expect(canvas(page).getByTestId('nts-join-overlay')).toHaveCount(1);
  await feature.getByRole('button', { name: 'Undo join batch' }).click();
  await expect(canvas(page).getByTestId('nts-join-overlay')).toHaveCount(0);
  await preview.click();
  await apply();
  await feature.getByRole('button', { name: 'Go to Save Project' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name:'Save Project', exact: true }).click()]);
  const archive = await readFile(await download.path());
  const zip = await JSZip.loadAsync(archive);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('text'));
  expect(manifest.ntsJoinProject.basis).toBe('pdf-sheet-only');
  expect(manifest.ntsJoinProject.joins).toHaveLength(1);
  const packagedPdf = await PDFDocument.load(await zip.file('original.pdf')!.async('uint8array'));
  expect(packagedPdf.getPage(0).node.Annots()?.size() ?? 0).toBe(0); // Review evidence is separate from the packaged PDF.

  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  try {
    const opened = await context.newPage();
    await stubNativeFilePickers(opened);
    await opened.goto('./');
    await opened.getByRole('tab', { name: 'Write', exact: true }).click();
    await opened.getByLabel('Import editable Writer project or PDF')
      .setInputFiles({ name:'nts-review.pdfhub.zip', mimeType:'application/zip', buffer:archive });
    await expect(opened.locator('[data-page="1"] canvas').first()).toBeVisible();
    await opened.getByRole('button', { name: '3D Canvas', exact: true }).click();
    await canvas(opened).getByRole('button', { name: 'Auto Join', exact:true }).click();
    await expect(panel(opened)).toContainText('1 review join on this page');
    await expect(panel(opened).getByRole('img', { name: 'NTS linked endpoints on the sheet' })).toBeVisible();
    await expect(canvas(opened).getByTestId('nts-join-overlay')).toHaveCount(0); // No restored pipe runs manufactured from review data.
  } finally {
    await context.close();
  }
});
