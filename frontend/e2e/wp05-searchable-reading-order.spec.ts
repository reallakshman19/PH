import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { persistWp05SyntheticEvidence } from './fixtures/wp05Evidence';

test('searchable OCR download preserves scan order and existing native PDF text', async ({ page }) => {
  test.setTimeout(180_000);
  await stubNativeFilePickers(page);
  await page.goto('./');
  const scans = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1500;
    canvas.height = 1300;
    const ctx = canvas.getContext('2d')!;
    const reset = () => { ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1500, 1300); ctx.fillStyle = 'black'; ctx.font = 'bold 38px Arial'; };
    reset();
    for (const [x, y, text] of [
      [80, 175, 'AMBER COPPER NORTH'], [80, 275, 'BIRCH CEDAR SOUTH'], [80, 375, 'DELTA MAPLE EAST'],
      [825, 210, 'EAGLE RIVER STONE'], [825, 310, 'FROST WATER CLOUD'], [825, 410, 'GREEN FIELD OCEAN'],
    ] as const) ctx.fillText(text, x, y);
    const lanes = canvas.toDataURL('image/png').split(',')[1];
    reset();
    ctx.strokeStyle = '#b0b0b0';
    for (const x of [70, 520, 960, 1430]) { ctx.beginPath(); ctx.moveTo(x, 100); ctx.lineTo(x, 530); ctx.stroke(); }
    for (const y of [100, 200, 310, 420, 530]) { ctx.beginPath(); ctx.moveTo(70, y); ctx.lineTo(1430, y); ctx.stroke(); }
    for (const [i, row] of ['ITEM COLOR FRUIT', 'ALPHA BLACK APPLE', 'BRAVO WHITE MANGO', 'DELTA GREEN MELON'].entries()) {
      row.split(' ').forEach((value, j) => ctx.fillText(value, 100 + j * 440, 167 + i * 108));
    }
    return [lanes, canvas.toDataURL('image/png').split(',')[1]];
  });
  const pdf = await PDFDocument.create();
  for (const raster of scans) {
    const image = await pdf.embedPng(Buffer.from(raster, 'base64'));
    pdf.addPage([750, 650]).drawImage(image, { x: 0, y: 0, width: 750, height: 650 });
  }
  pdf.addPage([750, 650]).drawText('NATIVE REVIEW SOURCE', { x: 40, y: 520, size: 18 });
  const source = await pdf.save();
  await persistWp05SyntheticEvidence('wp05-reading-order-source.pdf', Buffer.from(source));
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'wp05-reading-order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.', { timeout: 120_000 });
  await page.getByTestId('ocr-searchable-pdf-export-button').click();
  await expect(page.getByTestId('ocr-searchable-pdf-message')).toContainText('Searchable PDF created');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('ocr-searchable-pdf-download-button').click()]);
  const stream = await download.createReadStream();
  if (!stream) throw new Error('Searchable PDF download did not return bytes');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  await persistWp05SyntheticEvidence('wp05-reading-order-export.pdf', bytes);
  const reopened = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const expected = [
      'AMBER COPPER NORTH BIRCH CEDAR SOUTH DELTA MAPLE EAST EAGLE RIVER STONE FROST WATER CLOUD GREEN FIELD OCEAN',
      'ITEM COLOR FRUIT ALPHA BLACK APPLE BRAVO WHITE MANGO DELTA GREEN MELON',
      'NATIVE REVIEW SOURCE',
    ];
    expect(reopened.numPages).toBe(3);
    for (const [i, sequence] of expected.entries()) {
      const text = (await (await reopened.getPage(i + 1)).getTextContent()).items
        .map(item => 'str' in item ? item.str : '').join(' ').replace(/\s+/gu, ' ').trim();
      expect(text).toBe(sequence);
    }
  } finally { await reopened.destroy(); }
});
