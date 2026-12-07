import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('Find and Tag verifies literal and legacy callouts, and a repeat scan ignores generated text', async ({ page }) => {
  const drawing = await PDFDocument.create();
  const font = await drawing.embedFont(StandardFonts.Helvetica);
  const firstPage = drawing.addPage([792, 612]);
  firstPage.drawText('VALVE-12', { x: 150, y: 400, size: 12, font });
  firstPage.drawText('VALVE-12A', { x: 150, y: 320, size: 12, font });
  const secondPage = drawing.addPage([792, 612]);
  secondPage.drawText('PS-654321.7', { x: 150, y: 400, size: 12, font });
  const input = Buffer.from(await drawing.save());

  await stubNativeFilePickers(page);
  await page.goto('/Pdf-Hub/');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'iso-note.pdf', mimeType: 'application/pdf', buffer: input });
  await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Automate', exact: true }).click();
  await page.getByText('Specialized workflows', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Find and Tag', exact: true })).toBeVisible();
  const scope = page.getByLabel('Find / Label / Callout table');
  await scope.fill('valve-12,,"Inspect VALVE-12, including ""bonnet"""\nPS-654321.7,REST,"REST(4kN)"');
  await page.getByRole('button', { name: 'Preview Matches' }).click();
  await expect(page.getByText('2 target occurrence(s) found.')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Annotate PDF' }).click();
  await expect(page.getByText(/Verified 2 of 2 marker/)).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Preview Matches' }).click();
  await expect(page.getByText('2 current marker(s) skipped.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('0 target occurrence(s) found.')).toBeVisible();
});

test('Find and Tag handles spaced CSV, composite tags, rotated/cropped pages, Unicode, and {{date}} template verification', async ({ page }) => {
  const drawing = await PDFDocument.create();
  const font = await drawing.embedFont(StandardFonts.Helvetica);
  const rotated = drawing.addPage([800, 700]);
  rotated.setCropBox(100, 100, 650, 550);
  rotated.setRotation(degrees(90));
  rotated.drawText('LINE-XXX-1', { x: 350, y: 360, size: 12, font });
  const input = Buffer.from(await drawing.save());

  await stubNativeFilePickers(page);
  await page.goto('/Pdf-Hub/');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'rotated-composite.pdf', mimeType: 'application/pdf', buffer: input });
  await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Automate', exact: true }).click();
  await page.getByText('Specialized workflows', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Find and Tag', exact: true })).toBeVisible();
  await page.getByLabel('Find / Label / Callout table').fill('"XXX", "", "Check \u2265 10mm on {{date}}"');
  await page.getByLabel('Text box color').fill('#fef3c7');
  await page.getByLabel('Font color').fill('#991b1b');
  await page.getByLabel('Box border color').fill('#1d4ed8');
  await page.getByRole('button', { name: 'Preview Matches' }).click();
  await expect(page.getByText('1 target occurrence(s) found.')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Annotate PDF' }).click();
  await expect(page.getByText(/Verified 1 of 1 marker/)).toBeVisible({ timeout: 30_000 });
});
