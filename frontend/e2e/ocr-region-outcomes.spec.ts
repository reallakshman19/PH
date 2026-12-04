import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { OCR_ASSET_DIRECTORY } from '../src/core/ocr/engines/ocrAssetLayout';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 } });

async function openOcrSource(page: Page, scanned: boolean) {
  const source = await PDFDocument.create();
  source.addPage([540, 720]);
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({
    name: scanned ? 'F03-scan-only.pdf' : 'blank-ocr-outcome.pdf', mimeType: 'application/pdf',
    buffer: scanned ? await readFile('e2e/fixtures/F03-scan-only.pdf') : Buffer.from(await source.save()),
  });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('ocr-run-advanced-settings').getByText('Advanced OCR settings', { exact: true }).click();
  await page.getByTestId('ocr-engine-select').selectOption('tesseract-js');
}

async function selectRegion(page: Page, scanned = false) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  await openOcrSource(page, scanned);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();

  const bounds = await page.getByTestId('writer-overlay-capture').first().boundingBox();
  if (!bounds) throw new Error('OCR Area viewport unavailable');
  await page.mouse.move(bounds.x + (scanned ? bounds.width * .1 : 30),
    bounds.y + (scanned ? bounds.height * .135 : 30));
  await page.mouse.down();
  await page.mouse.move(bounds.x + (scanned ? bounds.width * .87 : 200),
    bounds.y + (scanned ? bounds.height * .222 : 105), { steps: 5 });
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
      /\/ocr-assets\/[^/]+\/worker\.min\.js$/,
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

    await selectRegion(page);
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
    expect(exceptions).toEqual([]);
  });
}

for (const scanned of [false, true]) {
  test(`Bundled OCR Area recognizes ${scanned ? 'the scanned phrase' : 'a blank crop'} without a third-party origin`,
    async ({ page, baseURL }) => {
      const origin = new URL(baseURL!).origin;
      const externalRequests: string[] = [];
      const assetRequests: string[] = [];
      await page.context().route(/^https?:/, async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) {
          externalRequests.push(url.href);
          return route.abort();
        }
        if (url.pathname.includes(`/${OCR_ASSET_DIRECTORY}/`)) assetRequests.push(url.pathname);
        return route.continue();
      });
      await selectRegion(page, scanned);
      expect(assetRequests).toEqual([]); // Opening the PDF doesn't download the OCR runtime.
      await page.getByTestId('ocr-region-run').click();
      await expect(page.getByTestId('ocr-region-action-message')).toContainText(
        scanned ? 'Region OCR completed.' : 'completed, but no text/table block was found',
        { timeout: 25_000 },
      );
      if (scanned) {
        await expect(page.getByTestId('ocr-region-result-preview')).toContainText(/ALPHA\s+VALVE\s+10\s+BAR/i);
      }
      await expect(page.getByTestId('ocr-region-action-error')).toHaveCount(0);
      expect(assetRequests).toEqual(expect.arrayContaining([
        expect.stringMatching(/\/worker\.min\.js$/),
        expect.stringMatching(/\/core\/tesseract-core-.*\.wasm\.js$/),
        expect.stringMatching(/\/lang\/eng\.traineddata\.gz$/),
      ]));
      expect(externalRequests.filter((url) => /tesseract|traineddata|naptha/i.test(url))).toEqual([]);
    });
}

for (const mode of ['main', 'worker-ocr'] as const) {
  test(`Document OCR (${mode}) loads selected languages lazily from the app origin`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const models: string[] = [];
    await page.context().route(/^https?:/, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.includes(`/${OCR_ASSET_DIRECTORY}/lang/`)) models.push(url.pathname.split('/').at(-1)!);
      return route.continue();
    });
    await stubNativeFilePickers(page);
    await page.goto('./');
    await openOcrSource(page, true);
    await page.getByTestId('ocr-pipeline-mode-select').selectOption(mode);
    await page.getByTestId('ocr-lang-chip-deu').click();
    expect(models).toEqual([]);
    await page.getByTestId('run-ocr-button').click();
    await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.', { timeout: 25_000 });
    expect([...new Set(models)].sort()).toEqual(['deu.traineddata.gz', 'eng.traineddata.gz']);
  });
}
