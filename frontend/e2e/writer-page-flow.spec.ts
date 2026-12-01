import { expect, test, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const label = (page: Page) => page.getByLabel('Writer rich text inline editor');
const canvas = (page: Page) => page.getByTestId('writer-blank-page-canvas');
const marker = (n: number) => 'Q' + String(n).padStart(4, '0');

async function setup(page: Page) {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
}

async function replaceText(page: Page, markers: string[]) {
  await expect(label(page)).toBeVisible();
  await label(page).press('Control+A');
  await page.keyboard.insertText(markers.join(' '));
  await label(page).press('Control+Enter');
  await expect(label(page)).toHaveCount(0);
}

async function getExport(page: Page, name: string) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [out] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return new Uint8Array(await readFile(await out.path()));
}

async function assertOrderedExport(bytes: Uint8Array, expected: string[], expectedPages: number) {
  const pdf = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    expect(pdf.numPages).toBe(expectedPages);
    const seen: string[] = [];
    for (let i = 1; i <= pdf.numPages; i += 1) {
      const sheet = await pdf.getPage(i);
      const strings = (await sheet.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []);
      seen.push(...(strings.join(' ').match(/Q\d{4}/g) ?? []));
      expect(sheet.view[2]).toBeCloseTo(595.28, 1);
      expect(sheet.view[3]).toBeCloseTo(841.89, 1);
    }
    expect(seen).toEqual(expected);
  } finally { await pdf.destroy(); }
}

test('Auto-flow uses one editable story, moves page breaks, and restores on fresh reopen', async ({ page, browser }) => {
  test.setTimeout(65000);
  await setup(page);
  await button(page, 'Blank Doc').click();
  await button(page, 'Create Writer document').click();
  await button(page, 'Writer Box').click();
  await canvas(page).first().click({ position: { x: 110, y: 130 } });
  if (!(await label(page).isVisible())) await page.locator('[data-writer-v2-element-id]').first().dblclick({ position: { x: 20, y: 15 } });
  const original = Array.from({ length: 470 }, (_, i) => marker(i + 1));
  await replaceText(page, original);
  await button(page, 'Auto-flow to next page').click();
  await expect(page.getByText('Auto-flow on', { exact: true })).toBeVisible();
  const count = await canvas(page).count();
  expect(count).toBeGreaterThanOrEqual(3);
  await expect(page.getByText('Continued on page 2', { exact: true })).toBeVisible();
  await expect(page.getByTestId('blank-doc-thumbnail-sidebar').getByText(`Pages (${count})`, { exact: true })).toBeVisible();
  await page.getByTestId('blank-thumb-card-2').click();
  await expect(page.getByRole('textbox', { name: `Page 2 of ${count}` })).toHaveValue('2');
  const preview = page.getByTestId('writer-flow-preview-layer').nth(1);
  await expect.poll(async () => preview.evaluate((node: HTMLCanvasElement) => {
    if (!node.width || !node.height) return false;
    const pixels = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 100 && pixels[i] < 100 && pixels[i + 1] < 100) return true;
    }
    return false;
  })).toBe(true);
  await assertOrderedExport(await getExport(page, 'Export flattened PDF'), original, count);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const [docxOutput] = await Promise.all([page.waitForEvent('download'), button(page, 'DOCX').click()]);
  const docx = await JSZip.loadAsync(await readFile(await docxOutput.path()));
  const wordXml = await docx.file('word/document.xml')!.async('string');
  expect(wordXml.match(/Q\d{4}/g)).toEqual(original);
  expect(wordXml).not.toMatch(/<w:br[^>]+w:type="page"/);


  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await button(page, 'Edit Auto-flow text').last().click();
  const shortened = original.slice(0, 24);
  await replaceText(page, shortened);
  await expect(page.getByText('Auto-flow on', { exact: true })).toBeVisible();
  await expect(canvas(page)).toHaveCount(1);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.keyboard.press('Control+z');
  await expect(canvas(page)).toHaveCount(count);
  const project = await getExport(page, 'Save Writer Project');
  const zip = await JSZip.loadAsync(project);
  const elements = JSON.parse(await zip.file('writer-elements.json')!.async('string'));
  const meta = JSON.parse(await zip.file('writer-document-meta.json')!.async('string'));
  expect(meta.pageCount).toBe(1);
  expect(elements).toHaveLength(1);
  expect(elements[0].flowToPages).toBe(true);

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await setup(reopened);
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'flow-test.pdfhub.zip', mimeType: 'application/zip', buffer: Buffer.from(project),
    });
    await expect(canvas(reopened)).toHaveCount(count);
    await assertOrderedExport(await getExport(reopened, 'Export flattened PDF'), original, count);
  } finally { await fresh.close(); }
});
