import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { jumpToPhase8gPage } from './phase8gBrowserBenchmarkSupport';

test.use({ viewport: { width: 1440, height: 900 } });

const F02_SHA256 = 'e9a40be14d253dd6916ff0d6a8ecbf1ccb36c4ca51452b98cddf6e345b812ddd';
const FIXTURE = path.join(process.cwd(), 'e2e/fixtures/F02-rotated-2p.pdf');

test('P05 F02: rotated source page 2 OCR Area recognizes ANCHOR from the real raster crop', async ({ page }) => {
  test.setTimeout(150_000);
  const bytes = await fs.readFile(FIXTURE);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(F02_SHA256);
  const native = await PDFDocument.load(bytes);
  expect(native.getPageCount()).toBe(2);
  expect(native.getPage(1).getRotation().angle).toBe(90);

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({
    name: 'F02-rotated-2p.pdf', mimeType: 'application/pdf', buffer: bytes,
  });
  await jumpToPhase8gPage(page, 2);
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('ocr-run-advanced-settings').getByText('Advanced OCR settings', { exact: true }).click();
  await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();

  // Scope the gesture to physical page 2; the virtualized viewer can render
  // both pages and a global .first() incorrectly targets page 1.
  const capture = page.locator('[data-page="2"]').getByTestId('writer-overlay-capture');
  await expect(capture).toBeVisible();
  const box = await capture.boundingBox();
  if (!box) throw new Error('Rotated F02 page has no selectable OCR viewport');

  // Independent native-PDF + rendered-image observation: ANCHOR on F02 p2
  // is enclosed by this slender region in the rotated portrait viewport.
  // This is deliberately not an entire-page OCR or author-supplied transcript.
  await page.mouse.move(box.x + box.width * 0.565, box.y + box.height * 0.082);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.708, box.y + box.height * 0.296, { steps: 8 });
  await page.mouse.up();
  const mode = page.getByTestId('ocr-document-region-mode-picker');
  await expect(mode).toBeVisible();
  await mode.getByRole('button', { name: 'text', exact: true }).click();
  await expect(page.getByTestId('ocr-region-row')).toHaveCount(1);
  await page.getByTestId('ocr-region-select').click();
  await expect(page.getByTestId('ocr-region-run')).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId('ocr-region-run').click();
  await expect(page.getByTestId('ocr-region-action-message')).toContainText('Region OCR completed.', { timeout: 100_000 });
  const recognized = (await page.getByTestId('ocr-region-result-preview').textContent()) ?? '';
  process.stdout.write('WP05_F02_ROTATED_P05 ' + JSON.stringify({
    source_sha256: F02_SHA256, physical_page: 2, native_rotate: 90,
    engine: 'tesseract-js', recognized,
  }) + '\n');
  await test.info().attach('F02-p2-rotated-ocr-area.png', {
    body: await page.screenshot(), contentType: 'image/png',
  });
  expect(recognized).toMatch(/ANCHOR/i);
});

test('OCR Area resolves a tiny tag on an A0-class page with rotation and a shifted CropBox', async ({ page }) => {
  test.setTimeout(120_000);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([3370, 2384]);
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  sheet.setCropBox(32, 40, 3190, 2220);
  sheet.setRotation(degrees(90));
  // +Y becomes right on the rotated viewport. A nearby decoy is just outside
  // the selected box and must not be recognized as part of the tag.
  sheet.drawText('PS-85174', { x: 423, y: 559, size: 3.8, font, rotate: degrees(90) });
  sheet.drawText('DECOY', { x: 423, y: 644, size: 7, font, rotate: degrees(90) });

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({
    name: 'synthetic-A0-rotated.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('ocr-run-advanced-settings').getByText('Advanced OCR settings', { exact: true }).click();
  await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();
  const capture = page.locator('[data-page="1"]').getByTestId('writer-overlay-capture');
  await expect(capture).toBeVisible();
  const box = await capture.boundingBox();
  if (!box) throw new Error('A0 OCR capture unavailable');
  // Independent 90° CropBox oracle: viewport x = Y - 40, y = X - 32.
  const start = { x: box.x + box.width * (553 - 40) / 2220, y: box.y + box.height * (407 - 32) / 3190 };
  const end = { x: box.x + box.width * (619 - 40) / 2220, y: box.y + box.height * (436 - 32) / 3190 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 7 });
  await page.mouse.up();

  const mode = page.getByTestId('ocr-document-region-mode-picker');
  await mode.getByRole('button', { name: 'text', exact: true }).click();
  await expect(page.getByTestId('ocr-region-row')).toHaveCount(1);
  await page.getByTestId('ocr-region-select').click();
  await page.getByTestId('ocr-region-run').click();
  await expect(page.getByTestId('ocr-region-action-message')).toContainText(/Region OCR (?:completed|returned partial results)/, { timeout: 15_000 });
  const recognized = (await page.getByTestId('ocr-region-result-preview').locator('pre').textContent()) ?? '';
  const diagnostic = await page.getByTestId('ocr-region-input-diagnostics').textContent();
  const dimensions = diagnostic?.match(/rendered directly at (\d+) × (\d+) pixels/);
  process.stdout.write(`WP05_LARGE_ROTATED_AREA ${JSON.stringify({ recognized: recognized.trim(), diagnostic })}\n`);
  expect(recognized.trim()).toBe('PS-85174');
  expect(dimensions).not.toBeNull();
  expect(Number(dimensions?.[1])).toBeGreaterThan(200);
  expect(Number(dimensions?.[2])).toBeGreaterThan(90);
  expect(Number(dimensions?.[1]) * Number(dimensions?.[2])).toBeLessThan(60_000);
});
