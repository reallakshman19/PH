import { test, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('photographed-page profile keeps separated columns at source coordinates in the reopened PDF', async ({ page }) => {
  test.setTimeout(90_000);
  const content = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1100;
    canvas.height = 1400;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1100, 1400);
    ctx.fillStyle = '#171717';
    ctx.font = 'bold 35px Arial, sans-serif';
    for (let i = 0; i < 12; i++) {
      ctx.fillText(i === 0 ? 'ALPHA VALVE' : 'Left service line', 80, 260 + i * 74);
      ctx.fillText(i === 0 ? 'OMEGA GAUGE' : 'Right service line', 670, 260 + i * 74);
    }
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(Buffer.from(content, 'base64'));
  pdf.addPage([550, 700]).drawImage(img, { x: 0, y: 0, width: 550, height: 700 });

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'photo-layout-synthetic.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.locator('[data-testid="ocr-run-advanced-settings"] summary').click();
  const profile = page.getByRole('combobox', { name: 'Profile', exact: true });
  await expect(profile).toHaveValue('clean-scan');
  await profile.selectOption('photographed-pages');
  await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.', { timeout: 45_000 });

  await page.getByRole('tab', { name: 'Write' }).click();
  const [project] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project' }).click(),
  ]);
  const stream = await project.createReadStream();
  if (!stream) throw new Error('Editable project download returned no stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  const result = JSON.parse(await zip.file('ocr/result.json')!.async('text')) as {
    profileId: string; pages: { words: { text: string; bbox: { x: number; y: number } }[] }[];
  };
  expect(result.profileId).toBe('photographed-pages');
  const left = result.pages[0].words.filter(word => word.text === 'ALPHA');
  const right = result.pages[0].words.filter(word => word.text === 'OMEGA');
  expect(left).toHaveLength(1);
  expect(right).toHaveLength(1);
  expect(left[0].bbox.x).toBeCloseTo(40, -1);
  expect(right[0].bbox.x).toBeCloseTo(335, -1);
  expect(Math.abs(left[0].bbox.y - right[0].bbox.y)).toBeLessThan(5);

  await page.getByTestId('ocr-searchable-pdf-export-button').click();
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.getByTestId('ocr-searchable-pdf-download-button').click(),
  ]);
  const out = await file.createReadStream();
  if (!out) throw new Error('Searchable export returned no stream');
  const pdfChunks: Buffer[] = [];
  for await (const chunk of out) pdfChunks.push(Buffer.from(chunk));
  const reopened = await getDocument({ data: new Uint8Array(Buffer.concat(pdfChunks)) }).promise;
  try {
    expect(reopened.numPages).toBe(1);
    const text = (await (await reopened.getPage(1)).getTextContent()).items;
    const labels = text.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
    expect(labels.match(/ALPHA/g)).toHaveLength(1);
    expect(labels.match(/OMEGA/g)).toHaveLength(1);
  } finally {
    await reopened.destroy();
  }
});
