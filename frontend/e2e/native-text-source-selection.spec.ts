import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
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
