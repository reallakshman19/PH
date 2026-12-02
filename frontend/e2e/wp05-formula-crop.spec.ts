import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('formula crop proposes unconfirmed LaTeX beside the source and requires confirmation', async ({ page }) => {
  test.setTimeout(90_000);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 650]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawText('x', { x: 96, y: 527, size: 28, font });
  for (const y of [541, 534]) sheet.drawLine({ start: { x: 125, y }, end: { x: 147, y }, thickness: 2 });
  sheet.drawText('12', { x: 180, y: 552, size: 26, font });
  sheet.drawLine({ start: { x: 167, y: 539 }, end: { x: 222, y: 539 }, thickness: 2 });
  sheet.drawText('34', { x: 180, y: 505, size: 26, font });

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'synthetic-fraction.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();
  const overlay = page.locator('[data-page="1"]').getByTestId('writer-overlay-capture');
  const box = await overlay.boundingBox();
  if (!box) throw new Error('No selection surface');
  await page.mouse.move(box.x + box.width * (80 / 500), box.y + box.height * (60 / 650));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * (236 / 500), box.y + box.height * (155 / 650), { steps: 8 });
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mark-equation').click();
  await page.getByTestId('ocr-region-select').click();
  await page.getByTestId('ocr-region-run').click();
  await expect(page.getByTestId('ocr-formula-suggestion')).toHaveText(/^[xX]=\\frac\{12\}\{34\}$/, { timeout: 45_000 });
  await expect(page.getByAltText('Original selected equation')).toBeVisible();
  await expect(page.getByTestId('ocr-region-equation-status')).toContainText('Unresolved');
  await expect(page.getByTestId('ocr-region-equation-editor')).toHaveValue('');
  const suggestion = (await page.getByTestId('ocr-formula-suggestion').textContent())!;
  await page.getByTestId('ocr-formula-use-draft').click();
  await expect(page.getByTestId('ocr-region-equation-editor')).toHaveValue(suggestion);
  await expect(page.getByTestId('ocr-region-equation-status')).toContainText('Unresolved');
  await page.getByTestId('ocr-region-save-confirm-latex').click();
  await expect(page.getByTestId('ocr-region-equation-status')).toContainText('Confirmed LaTeX');
});
