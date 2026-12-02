import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const a4 = [595.28, 841.89] as const;

async function verifyVectorPrint(page: Page, label: string, pageSizes: ReadonlyArray<readonly [number, number]>, source?: string) {
  await page.keyboard.press('Control+p');
  const dialog = page.getByRole('dialog', { name: 'Print PDF' });
  await expect(dialog.getByText(/Print PDF ready/)).toBeVisible();
  const [output] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download print PDF' }).click()]);
  expect(output.suggestedFilename()).toMatch(/-print\.pdf$/);
  expect(await page.locator('iframe[data-pdf-hub-print-frame]').count()).toBe(0);

  const pdf = await getDocument({ data: new Uint8Array(await readFile(await output.path())) }).promise;
  try {
    expect(pdf.numPages).toBe(pageSizes.length);
    for (const [index, [width, height]] of pageSizes.entries()) {
      const sheet = await pdf.getPage(index + 1);
      const [x0, y0, x1, y1] = sheet.view;
      expect(x1 - x0).toBeCloseTo(width, 1);
      expect(y1 - y0).toBeCloseTo(height, 1);
      const text = (await sheet.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
      if (index === 0) {
        expect(text).toContain(label);
        if (source) expect(text).toContain(source);
      }
    }
    expect(await pdf.getAttachments()).toBeNull();
  } finally { await pdf.destroy(); }
}

async function typeInWriter(page: Page, label: string, blank = false) {
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  if (blank) await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 100, y: 140 } });
  const editor = page.getByLabel('Writer rich text inline editor');
  if (blank && !(await editor.isVisible())) {
    await page.locator('[data-writer-v2-element-id]').first().dblclick({ position: { x: 20, y: 15 } });
  }
  await expect(editor).toBeVisible();
  await editor.press('Control+A');
  await page.keyboard.insertText(label);
  // Ctrl+P must include active text that has not been committed by clicking Done.
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stubNativeFilePickers(page);
  // Exercise the deterministic same-PDF fallback. The browser-native viewer
  // and OS print dialog are not required on all CI platforms.
  await page.addInitScript(() => Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: false }));
  await page.goto('./');
});

test('Ctrl+P produces searchable A4 PDF from the active standalone Writer editor', async ({ page }) => {
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();
  await page.getByRole('dialog', { name: 'New Blank Document' }).getByRole('button', { name: 'Create Writer document' }).click();
  await typeInWriter(page, 'PRINT-BLANK-WRITER', true);
  await verifyVectorPrint(page, 'PRINT-BLANK-WRITER', [a4]);
});

test('Ctrl+P includes Writer-only PDF edits without reformatting any PDF page', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([...a4]).drawText('PRINT-SOURCE-CONTROL', { x: 20, y: 700, size: 12 });
  const landscape = [720, 420] as const;
  pdf.addPage([...landscape]).drawText('Landscape control', { x: 20, y: 350, size: 12 });
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await picker).setFiles({ name: 'print-control.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await typeInWriter(page, 'PRINT-PDF-WRITER-ONLY');
  await verifyVectorPrint(page, 'PRINT-PDF-WRITER-ONLY', [a4, landscape], 'PRINT-SOURCE-CONTROL');
});

test('Ctrl+P prepares in place and opens a viewer only on explicit request', async ({ page, context }) => {
  const source = await PDFDocument.create();
  source.addPage([...a4]).drawText('NATIVE-PRINT-HANDOFF');
  const bytes = await source.save();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await picker).setFiles({ name: 'native.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.evaluate(() => {
    // Assert the app's handoff, without assuming the sandbox has an inline
    // PDF renderer or invoking an OS print queue.
    Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: true });
    const createUrl = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = createUrl(blob);
      if (blob instanceof Blob && blob.type === 'application/pdf') document.body.dataset.printPdfTestUrl = url;
      return url;
    };
  });
  const count = context.pages().length;
  await page.keyboard.press('Control+p');
  const dialog = page.getByRole('dialog', { name: 'Print PDF' });
  await expect(dialog.getByText(/Print PDF ready/)).toBeVisible();
  expect(context.pages()).toHaveLength(count);
  const [viewer] = await Promise.all([context.waitForEvent('page'), dialog.getByRole('button', { name: 'Open print preview' }).click()]);
  try {
    await page.waitForFunction(() => Boolean(document.body.dataset.printPdfTestUrl));
    const output = await page.evaluate(async () => {
      const response = await fetch(document.body.dataset.printPdfTestUrl!);
      return [...new Uint8Array(await response.arrayBuffer())];
    });
    expect(Buffer.from(output)).toEqual(Buffer.from(bytes));
  } finally { await viewer.close(); }
});
