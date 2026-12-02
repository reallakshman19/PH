import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test('the first Browse selection stays visibly in progress and opens once', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfBytes = Array.from(await pdf.save());
  await page.addInitScript((bytes) => {
    const testState = window as Window & {
      showOpenFilePicker: () => Promise<unknown[]>;
      pickerCalls: number;
      finishRead: () => void;
    };
    testState.pickerCalls = 0;
    const readGate = new Promise<void>(resolve => { testState.finishRead = resolve; });
    testState.showOpenFilePicker = async () => {
      testState.pickerCalls++;
      const file = new File([Uint8Array.from(bytes)], 'first-selection.pdf', { type: 'application/pdf' });
      const original = file.slice.bind(file);
      file.slice = (...args) => {
        const blob = original(...args);
        const read = blob.arrayBuffer.bind(blob);
        blob.arrayBuffer = async () => { await readGate; return read(); };
        return blob;
      };
      return [{ getFile: async () => file }];
    };
  }, pdfBytes);
  await page.goto('./');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  const opening = page.getByRole('button', { name: 'Opening PDF…', exact: true });
  await expect(opening).toBeDisabled();
  await expect(page.getByText('Opening the selected PDF.')).toBeAttached();
  await page.evaluate(() => (window as Window & { finishRead: () => void }).finishRead());
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { pickerCalls: number }).pickerCalls)).toBe(1);
});
