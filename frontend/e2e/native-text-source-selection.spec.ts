import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' });

test('alternating real source-owned selections cannot retain the first inline draft', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const texts = ['FIRST SOURCE RUN', 'SECOND SOURCE RUN', 'THIRD SOURCE RUN'];
  for (const [index, text] of texts.entries()) {
    sheet.drawText(text, { x: 90, y: 690 - index * 100, size: 14, font });
  }
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({
    name: 'native-source-selection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  });
  const items = page.locator('[data-page="1"] [data-existing-text-native-id]');
  await expect(items).toHaveCount(3);
  const input = page.getByTestId('inline-existing-text-input');
  test.setTimeout(120_000);
  for (const index of Array.from({ length: 50 }, (_, i) => i % 3)) {
    const item = items.nth(index);
    await item.scrollIntoViewIfNeeded();
    const rect = await item.boundingBox();
    if (!rect) throw new Error('Native source hit geometry missing');
    const id = await item.getAttribute('data-existing-text-native-id');
    await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await expect(input).toHaveValue(texts[index]);
    await expect(page.getByTestId('existing-text-span-select')).toHaveValue(id!);
  }
});

test('mixed-size native heading is selected as one row and its physical run remains individually selectable', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const x = 90, y = 690;
  const first = 'AB', second = 'CD';
  const secondX = x + font.widthOfTextAtSize(first, 14) - 0.35;
  const thirdX = secondX + font.widthOfTextAtSize(second, 9) - 0.25;
  sheet.drawText(first, { x, y, size: 14, font });
  sheet.drawText(second, { x: secondX, y, size: 9, font });
  sheet.drawText(' ', { x: thirdX, y, size: 14, font });
  sheet.drawText('OTHER', { x: 300, y, size: 14, font });
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({
    name: 'mixed-source-heading.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  });
  const row = page.locator('[data-page="1"] [data-existing-text-native-members="3"]');
  await expect(row).toHaveCount(1);
  const rect = await row.boundingBox();
  if (!rect) throw new Error('Native row hit geometry missing');
  const id = await row.getAttribute('data-existing-text-native-id');
  await page.mouse.dblclick(rect.x + 3, rect.y + rect.height / 2);
  const input = page.getByTestId('inline-existing-text-input');
  await expect(input).toHaveValue('ABCD ');
  await expect(page.getByTestId('existing-text-span-select')).toHaveValue(id!);
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  // The row remains the primary selection. Its single-run alternative is
  // exposed through the same hit geometry and does not rediscover text.
  await page.keyboard.down('Alt');
  try {
    await page.mouse.dblclick(rect.x + 3, rect.y + rect.height / 2);
  } finally { await page.keyboard.up('Alt'); }
  await expect(input).toHaveValue(first);
});

test('nested shared Form source selection edits one invocation and saves native text', async ({ page }) => {
  test.setTimeout(120_000);
  const doc = await PDFDocument.create();
  const first = doc.addPage([600, 800]), second = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const leaf = doc.context.register(doc.context.flateStream('BT /F 14 Tf 1 0 0 1 10 20 Tm (ORIGINAL LABEL) Tj ET\n', {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0,0,220,50], Resources: { Font: { F: font.ref } },
  }));
  const assembly = doc.context.register(doc.context.flateStream('/Inner Do\n', {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0,0,240,60], Resources: { XObject: { Inner: leaf } },
  }));
  const shared = doc.context.register(doc.context.flateStream('q 1 0 0 1 90 650 cm /Outer Do Q\nq 1 0 0 1 90 450 cm /Outer Do Q\n'));
  const resources = doc.context.register(doc.context.obj({ XObject: { Outer: assembly } }));
  for (const sheet of [first, second]) {
    sheet.node.set(PDFName.of('Contents'), shared);
    sheet.node.set(PDFName.of('Resources'), resources);
  }
  const original = await doc.save();
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({ name: 'nested-shared.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original) });
  const items = page.locator('[data-page="1"] [data-existing-text-native-id]');
  await expect(items).toHaveCount(2);
  const ids = await items.evaluateAll(elements => elements.map(el => el.getAttribute('data-existing-text-native-id')));
  expect(new Set(ids).size).toBe(2);
  const chosen = items.nth(1);
  await chosen.scrollIntoViewIfNeeded();
  const box = await chosen.boundingBox();
  if (!box) throw new Error('Missing selected Form geometry');
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const field = page.getByTestId('inline-existing-text-input');
  await expect(field).toHaveValue('ORIGINAL LABEL');
  await expect(page.getByTestId('existing-text-span-select')).toHaveValue(ids[1]!);
  await field.fill('NEW LABEL');
  await field.press('Enter');
  await expect(page.getByText('Text replaced natively', { exact: true }).last()).toBeVisible();
  await expect(items.nth(1)).not.toHaveAttribute('data-existing-text-native-id', ids[1]!);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  const saved = Uint8Array.from(await readFile((await download.path())!));
  const reader = await getDocument({ data: saved.slice() }).promise;
  try {
    const read = async (index: number) => (await (await reader.getPage(index)).getTextContent()).items
      .flatMap(item => 'str' in item && item.str.trim() ? [{ text: item.str, x: item.transform[4], y: item.transform[5] }] : []);
    expect(await read(1)).toEqual([{ text: 'ORIGINAL LABEL', x: 100, y: 670 }, { text: 'NEW LABEL', x: 100, y: 470 }]);
    expect(await read(2)).toEqual([{ text: 'ORIGINAL LABEL', x: 100, y: 670 }, { text: 'ORIGINAL LABEL', x: 100, y: 470 }]);
  } finally { await reader.destroy(); }
  const reopened = await PDFDocument.load(saved);
  const originalDoc = await PDFDocument.load(original);
  expect(reopened.getPage(1).node.get(PDFName.of('Contents'))?.toString()).toBe(shared.toString());
  for (const ref of [leaf, assembly, shared]) {
    expect(decodePDFRawStream(reopened.context.lookup(ref, PDFRawStream)).decode())
      .toEqual(decodePDFRawStream(originalDoc.context.lookup(ref, PDFRawStream)).decode());
  }
});
