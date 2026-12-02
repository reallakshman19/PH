import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1480, height: 1340 } });

async function openFixture(page: Page) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000; canvas.height = 1160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000'; ctx.font = '44px Arial';
    for (const [i, value] of ['62 h', '−0.7 m', '0.11 km/s', '9.77 m/s²', '½ h'].entries()) {
      ctx.fillText(value, 150, 220 + i * 120);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from(png, 'base64'));
  pdf.addPage([500, 580]).drawImage(image, { x: 0, y: 0, width: 500, height: 580 });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click()]);
  await picker.setFiles({ name: 'sample-numbers.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByRole('tab', { name: 'Annotate' }).click();
}

async function selectField(page: Page, i: number) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();
  const box = await page.locator('[data-page="1"]').getByTestId('writer-overlay-capture').boundingBox();
  if (!box) throw new Error('PDF OCR selection surface missing.');
  const y = 177 + i * 120;
  await page.mouse.move(box.x + box.width * 138 / 1000, box.y + box.height * y / 1160);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * [250, 320, 359, 369, 270][i] / 1000,
    box.y + box.height * (y + 62) / 1160, { steps: 6 });
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button', { name: 'text', exact: true }).click();
  await page.getByTestId('ocr-region-select').last().click();
  await page.getByTestId('ocr-structure-kind').selectOption('number');
  await page.getByRole('button', { name: 'Check number', exact: true }).click();
  const review = page.getByRole('region', { name: 'Numeric OCR review' });
  await expect(review.getByRole('img', { name: 'Original number crop' })).toBeVisible();
  await expect(review.getByTestId('ocr-numeric-opinion')).toBeVisible({ timeout: 45_000 });
  return review;
}

test('Check number stays local and holds its findings out of document content', async ({ page, context, baseURL }) => {
  test.skip(process.env.WP05_NUMERIC_PREVIEW !== '1', 'requires a built numeric preview');
  test.setTimeout(150_000);
  if (!baseURL) throw new Error('Use the compiled preview origin.');
  const origin = new URL(baseURL).origin;
  const outside: string[] = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'blob:' || url.protocol === 'data:') return route.continue();
    outside.push(url.origin);
    return route.abort();
  });
  const modelResponses: number[] = [];
  page.on('response', response => {
    if (response.url().endsWith('/en-ppocrv5-mobile-rec.onnx')) modelResponses.push(response.status());
  });
  await openFixture(page);
  expect(modelResponses).toEqual([]);
  const steady = await selectField(page, 0);
  await expect(steady.getByTestId('ocr-numeric-tesseract')).toHaveText(/62\s*h/u);
  await expect(steady.getByTestId('ocr-numeric-opinion')).toHaveText('Same reading. Still unverified.');
  await expect(page.getByTestId('ocr-region-convert')).toBeDisabled();
  await expect(page.getByTestId('ocr-region-result-preview')).toHaveCount(0);

  for (const [i, expected] of [
    [1, /^[-−]0\.7\s*m$/u], [2, /^0\.11\s*km\/s$/u], [3, /^9\.77\s*m\/s²$/u],
  ] as const) {
    const review = await selectField(page, i);
    const value = review.getByTestId('ocr-numeric-opinion');
    await expect(value).toHaveText(new RegExp(`${expected.source.slice(0, -1)}$|^Same reading\\. Still unverified\\.$|^No stable short number and unit to show\\.$`, 'u'));
    if (await value.textContent() === 'Same reading. Still unverified.') {
      const baseline = (await review.getByTestId('ocr-numeric-tesseract').textContent() ?? '')
        .replace(/\s+/gu, ' ').trim();
      expect(baseline).toMatch(expected);
    }
  }

  await expect((await selectField(page, 4)).getByTestId('ocr-numeric-opinion'))
    .toHaveText('No stable short number and unit to show.');
  expect(modelResponses).toContain(200);
  expect(outside).toEqual([]);
});

test('a missing optional model leaves the source and Tesseract visible', async ({ page, context }) => {
  test.skip(process.env.WP05_NUMERIC_PREVIEW !== '1', 'requires a built numeric preview');
  test.setTimeout(65_000);
  await context.route('**/en-ppocrv5-mobile-rec.onnx', route => route.fulfill({ status: 404 }));
  await openFixture(page);
  const review = await selectField(page, 0);
  await expect(review.getByTestId('ocr-numeric-tesseract')).toHaveText(/62\s*h/u);
  await expect(review.getByTestId('ocr-numeric-opinion')).toHaveText('Second engine unavailable.');
  await expect(page.getByTestId('ocr-region-convert')).toBeDisabled();
});

test('queue keeps two source crops separate and advances only after a human decision', async ({ page, context }) => {
  test.skip(process.env.WP05_NUMERIC_PREVIEW !== '1', 'requires a built numeric preview');
  test.setTimeout(110_000);
  await context.route('**/en-ppocrv5-mobile-rec.onnx', route => route.fulfill({ status: 404 }));
  await openFixture(page);

  await selectField(page, 0);
  await page.getByRole('button', { name: 'Add to numeric review queue' }).click();
  await expect(page.getByRole('button', { name: 'Already queued' })).toBeDisabled();
  await selectField(page, 1);
  await page.getByRole('button', { name: 'Add to numeric review queue' }).click();

  const queue = page.getByRole('region', { name: 'Numeric review queue' });
  await expect(queue.getByRole('status')).toHaveText('2 pending · 0 reviewed');
  await queue.getByRole('button', { name: 'Open numeric review queue' }).click();
  const crop = queue.getByRole('img', { name: 'Original number crop' });
  const keyedPixels = () => crop.evaluate(async (img: HTMLImageElement) => {
    const image = await (await fetch(img.src)).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', image))).join(',');
  });
  const firstPixels = await keyedPixels();
  await expect(queue.getByTestId('ocr-numeric-tesseract')).toHaveText(/62\s*h/u);
  await queue.getByRole('button', { name: 'Skip for now' }).click();
  await expect.poll(keyedPixels).not.toBe(firstPixels);
  await expect(queue.getByRole('status')).toHaveText('2 pending · 0 reviewed');
  await queue.getByRole('button', { name: 'Skip for now' }).click();
  await expect.poll(keyedPixels).toBe(firstPixels);

  await queue.getByRole('button', { name: 'Confirm Tesseract and next' }).click();
  await expect(queue.getByRole('status')).toHaveText('1 pending · 1 reviewed');
  await expect.poll(keyedPixels).not.toBe(firstPixels);
  const correction = queue.getByLabel('Corrected value and unit');
  await correction.fill('−0.7');
  await expect(queue.getByRole('button', { name: 'Record correction and next' })).toBeDisabled();
  await correction.fill('−0.7 m');
  await queue.getByRole('button', { name: 'Record correction and next' }).click();
  await expect(queue.getByRole('status')).toHaveText('0 pending · 2 reviewed');
  await queue.getByText('Reviewed values (2)').click();
  await expect(queue.getByText('Page 1: −0.7 m', { exact: true })).toBeVisible();
  await expect(queue.getByText(/Page 1: 62\s*h/u)).toBeVisible();
  await expect(page.getByTestId('ocr-region-result-preview')).toHaveCount(0);
  await expect(page.getByTestId('ocr-region-convert')).toBeDisabled();
  await page.getByTestId('ocr-region-delete').first().click();
  await expect(queue.getByRole('status')).toHaveText('0 pending · 1 reviewed');
  await expect(queue.getByText(/Page 1: 62\s*h/u)).toHaveCount(0);
});
