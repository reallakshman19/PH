import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 } });

async function selectBlankRegion(page: Page) {
  const source = await PDFDocument.create();
  source.addPage([540, 720]);
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({
    name: 'blank-ocr-outcome.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(await source.save()),
  });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('ocr-run-advanced-settings').locator('summary').click();
  await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();

  const bounds = await page.getByTestId('writer-overlay-capture').first().boundingBox();
  if (!bounds) throw new Error('OCR Area viewport unavailable');
  await page.mouse.move(bounds.x + 30, bounds.y + 30);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 200, bounds.y + 105, { steps: 5 });
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker')
    .getByRole('button', { name: 'text', exact: true }).click();
  await page.getByTestId('ocr-region-select').click();
}

for (const failure of ['worker script', 'language initialization', 'recognition'] as const) {
  test(`OCR Area distinguishes ${failure} failure from a completed empty retry`, async ({ page }) => {
    let mode: typeof failure | 'empty' = failure;
    let workerLoads = 0;
    const exceptions: Error[] = [];
    page.on('pageerror', (error) => exceptions.push(error));

    // Deliberately control only the Tesseract worker transport. The actual
    // package client, app engine, page crop, runner and UI all execute.
    await page.context().route(
      /\/tesseract\.js@[^/]+\/dist\/worker\.min\.js$/,
      async (route) => {
        workerLoads += 1;
        if (mode === 'worker script') {
          await route.abort('failed');
          return;
        }
        await route.fulfill({
          contentType: 'application/javascript',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: `
            const mode = ${JSON.stringify(mode)};
            self.addEventListener('message', ({ data: job }) => {
              const isLanguageError = mode === 'language initialization' && job.action === 'loadLanguage';
              const isRecognitionError = mode === 'recognition' && job.action === 'recognize';
              self.postMessage({
                workerId: job.workerId,
                jobId: job.jobId,
                action: job.action,
                status: isLanguageError || isRecognitionError ? 'reject' : 'resolve',
                data: isLanguageError ? 'Language data unavailable'
                  : isRecognitionError ? 'Worker could not recognize this crop'
                  : job.action === 'recognize' ? { text: '', blocks: [], confidence: 0 } : {},
              });
            });
          `,
        });
      },
    );

    await selectBlankRegion(page);
    const run = page.getByTestId('ocr-region-run');
    const error = page.getByTestId('ocr-region-action-error');
    const message = page.getByTestId('ocr-region-action-message');
    const preview = page.getByTestId('ocr-region-result-preview');
    const convert = page.getByTestId('ocr-region-convert');
    await run.click();
    await expect(error).toContainText('Region OCR failed.', { timeout: 15_000 });
    await expect(error).toContainText(failure === 'recognition'
      ? 'Worker could not recognize this crop'
      : 'Could not start the OCR engine');
    if (failure === 'language initialization') await expect(error).toContainText('Language data unavailable');
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(message).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(convert).toBeDisabled();
    await expect(run).toBeEnabled();

    mode = 'empty';
    await run.click();
    await expect(message).toContainText('completed, but no text/table block was found');
    await expect(preview).toContainText('(No text found)');
    await expect(error).toHaveCount(0);
    await expect(convert).toBeDisabled();
    expect(workerLoads).toBe(2);
    // Chromium can also report the intentionally blocked worker bootstrap as
    // a worker exception. No library-level async throw should escape the app.
    expect(exceptions.filter((error) => failure !== 'worker script'
      || !/importScripts.*worker\.min\.js.*failed to load/.test(error.message))).toEqual([]);
  });
}
