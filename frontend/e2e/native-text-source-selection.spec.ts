import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test.use({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' });

test('alternating real source-owned selections cannot retain the first inline draft', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const texts = ['FIRST SOURCE RUN', 'SECOND SOURCE RUN', 'THIRD SOURCE RUN'];
  for (const [index, text] of texts.entries()) {
    sheet.drawText(text, { x: 90, y: 690 - index * 100, size: 14, font });
  }
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({
    name: 'native-source-selection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  });
  const items = page.locator('[data-page="1"] [data-existing-text-native-id]');
  await expect(items).toHaveCount(3);
  const input = page.getByTestId('inline-existing-text-input');
  for (const index of [0, 1, 2, 0, 2, 1, 0, 1, 2, 1, 0, 2]) {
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
