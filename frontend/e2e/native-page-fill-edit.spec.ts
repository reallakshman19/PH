import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream, PDFArray, decodePDFRawStream, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' });

async function openFixture(page: Page, bytes: Uint8Array) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({ name: 'page-fills.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}
async function selectMode(page: Page, count: number) {
  const toggle = page.getByTestId('native-page-fills-toggle');
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(toggle).toHaveText('Page fills (' + count + ')');
  const hits = page.locator('[data-page="1"]').getByTestId('native-page-fill-hit');
  await expect(hits).toHaveCount(count);
  return hits;
}

test('embedded fills can be recolored, removed, undone, saved and reopened without creating annotations', async ({ page }) => {
  test.setTimeout(120_000);
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Original native text', { x: 90, y: 680, size: 12, font });
  const key = PDFName.of('Contents');
  const textStreams = sheet.node.lookup(key, PDFArray).asArray();
  const source = 'q 1 1 0 rg 80 675 m 230 675 l 230 692 l 80 692 l h f 80 575 150 17 re f 80 475 150 17 re f 80 375 150 17 re f Q\n';
  const path = doc.context.register(doc.context.flateStream(source));
  sheet.node.set(key, doc.context.obj([path, ...textStreams]));
  await openFixture(page, await doc.save());
  let hits = await selectMode(page, 4);
  await hits.first().click();
  await page.getByLabel('Fill color').fill('#00ffff');
  await page.getByRole('button', { name: 'Apply color', exact: true }).click();
  await expect(page.getByText('Recolor embedded page fill', { exact: true })).toBeVisible();
  hits = await selectMode(page, 4);
  await expect(hits.first()).toHaveAttribute('data-fill-color', '#00ffff');
  await hits.nth(1).click();
  await page.getByRole('button', { name: 'Remove fill', exact: true }).click();
  await expect(page.getByText('Remove embedded page fill', { exact: true })).toBeVisible();
  await selectMode(page, 3);
  await page.getByTitle('Undo', { exact: true }).click();
  await selectMode(page, 4);
  await page.getByTitle('Redo', { exact: true }).click();
  await selectMode(page, 3);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  const output = await readFile((await saved.path())!);
  const written = await PDFDocument.load(output);
  expect(written.getPageCount()).toBe(1);
  const contents = written.getPage(0).node.lookup(key);
  const entries = contents instanceof PDFArray ? contents.asArray() : [written.getPage(0).node.get(key)!];
  const program = entries.map(ref => new TextDecoder().decode(decodePDFRawStream(written.context.lookup(ref, PDFRawStream)).decode())).join('\n');
  expect(program).toContain('0 1 1 rg');
  expect(program).toContain('80 575 150 17 re n');
  expect(written.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.size() ?? 0).toBe(0);
  const reader = await getDocument({ data: Uint8Array.from(output) }).promise;
  try {
    const text = await (await reader.getPage(1)).getTextContent();
    expect(text.items.flatMap(item => 'str' in item ? [item.str] : []).join('')).toContain('Original native text');
  } finally { await reader.destroy(); }
  const reopened = await page.context().newPage();
  await openFixture(reopened, output);
  const reopenedHits = await selectMode(reopened, 3);
  await expect(reopenedHits.first()).toHaveAttribute('data-fill-color', '#00ffff');
});

test('page fill inventory is explicitly requested per page, including an empty page', async ({ page }) => {
  const doc = await PDFDocument.create();
  const first = doc.addPage([612, 792]);
  first.drawRectangle({ x: 90, y: 600, width: 100, height: 20 });
  doc.addPage([612, 792]);
  await openFixture(page, await doc.save());
  const firstToggle = page.getByTestId('native-page-fills-toggle');
  await expect(firstToggle).toHaveAttribute('data-page-number','1');
  await expect(page.getByTestId('native-page-fill-toolbar-slot').getByTestId('native-page-fills-toggle')).toHaveCount(1);
  await expect(page.locator('[data-page]').getByTestId('native-page-fills-toggle')).toHaveCount(0);
  await expect(firstToggle).toHaveAttribute('data-load-state', 'idle');
  await expect(firstToggle).toHaveText('Load page fills');
  await expect(page.getByTestId('native-page-fill-hit')).toHaveCount(0);
  await firstToggle.click();
  await expect(firstToggle).toHaveAttribute('data-load-state', 'ready');
  await page.getByRole('button', { name: /^Page 2\b/ }).click();
  const secondToggle = page.getByTestId('native-page-fills-toggle');
  await expect(secondToggle).toHaveAttribute('data-page-number','2');
  await expect(page.getByTestId('native-page-fills-toggle')).toHaveCount(1);
  await expect(secondToggle).toHaveAttribute('data-load-state', 'idle');
  await secondToggle.click();
  await expect(secondToggle).toHaveText('Page fills (0)');
  await expect(secondToggle).toHaveAttribute('data-load-state', 'ready');
  await expect(page.locator('[data-page="1"]').getByTestId('native-page-fill-hit')).toHaveCount(0);
  await page.getByRole('button',{name:/^Page 1\b/}).click();
  await expect(firstToggle).toHaveAttribute('data-page-number','1');
  await expect(firstToggle).toHaveAttribute('data-load-state','ready');
  await expect(page.locator('[data-page="1"]').getByTestId('native-page-fill-hit')).toHaveCount(1);
});
