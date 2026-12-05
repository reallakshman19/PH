import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const expectedRows = [
  'SCAN FIXTURE 001', 'ALPHA VALVE 10 BAR', 'BETA PUMP 25 L/MIN', 'TAG P-101',
];
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function extract(pdf: Buffer): Promise<string> {
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  try {
    expect(document.numPages).toBe(1);
    const text = await (await document.getPage(1)).getTextContent();
    return text.items.map(item => 'str' in item ? item.str : '').join(' ').replace(/\s+/g, ' ').trim();
  } finally {
    await document.destroy();
  }
}

async function download(page: Page, action: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFile(await file.path());
}

test.use({ viewport: { width: 1440, height: 950 } });

test('image-only PDF is recognized with real local OCR, exportable, and preserved in an editable project', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const source = await readFile(path.resolve('e2e/fixtures/F03-scan-only.pdf'));
  expect(sha256(source)).toBe('658b6536b8edc10931744bd75707155a0e731666c04c6ff46e8591d016f258f7');
  expect(await extract(source)).toBe('');
  const origin = new URL(baseURL!).origin;
  const requests: string[] = [];
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on('request', request => requests.push(request.url()));
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'F03-scan-only.pdf', mimeType: 'application/pdf', buffer: source });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();

  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  const panel = page.getByTestId('ocr-panel');
  await panel.getByTestId('ocr-run-advanced-settings').getByText('Advanced OCR settings', { exact: true }).click();
  await expect(panel.getByTestId('ocr-engine-select')).toHaveValue('tesseract-js');
  await panel.getByTestId('run-ocr-button').click();
  await expect(panel.getByTestId('ocr-run-status')).toContainText('OCR complete.', { timeout: 85_000 });

  await panel.getByTestId('ocr-searchable-pdf-export-button').click();
  const searchable = await download(page, () => panel.getByTestId('ocr-searchable-pdf-download-button').click());
  const text = await extract(searchable);
  for (const expected of expectedRows) expect(text).toContain(expected);

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const projectBytes = await download(page, () => page.getByRole('button', { name: 'Save Project', exact: true }).click());
  const project = await JSZip.loadAsync(projectBytes);
  expect(await project.file('original.pdf')!.async('nodebuffer')).toEqual(source);
  const typed = JSON.parse(await project.file('ocr/result.json')!.async('text'));
  expect(typed.engineId).toBe('tesseract-js');
  expect(typed.pages).toHaveLength(1);
  const actual = typed.pages[0];
  expect(actual.status).toBe('success');
  const words = actual.words.map((word: { text: string; bbox: { x: number; y: number; width: number; height: number } }) => ({
    text: word.text, bbox: word.bbox,
  }));
  expect(words.length).toBeGreaterThanOrEqual(13);
  expect(requests.some(url => /eng[.]traineddata/.test(url) && new URL(url).origin === origin)).toBe(true);
  const proofPath = process.env.SCAN_OCR_PROOF_PATH;
  if (proofPath) await writeFile(proofPath, JSON.stringify({
    sourceDigest: sha256(source), engineId: typed.engineId, pageType: actual.pageType,
    geometryProvenance: actual.geometryProvenance, text, words,
  }, null, 2));
});
