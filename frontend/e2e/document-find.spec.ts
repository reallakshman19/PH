import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function openFindPdf(page: Page, name = 'find sample', tags = ['PS-111042.5', 'PS-456']) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, tag] of tags.entries()) {
    const sheet = pdf.addPage([500, 600]);
    sheet.drawText(tag, { font, x: 50, y: 460, size: 20 });
    if (index === 1) sheet.setRotation(degrees(90));
  }
  pdf.addPage([500, 600]); // No searchable text.
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 20_000 });
}

test('toolbar Find stays compact and shares patterns, page coverage and navigation with Results', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await openFindPdf(page);
  await page.keyboard.press('Control+f');
  const find = page.getByRole('searchbox', { name: 'Find in document' });
  await expect(find).toBeFocused();
  await find.fill('PS-111042.5');
  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText('1/1');
  await expect(page.getByRole('textbox', { name: 'Search results query' })).toHaveCount(0);
  await expect(page.getByTestId('search-floating-hud')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show search results' }).click();
  const query = page.getByRole('textbox', { name: 'Search results query' });
  await expect(query).toHaveValue('PS-111042.5');
  await page.getByText('Search options', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Pattern search' }).check();
  await query.fill('PS-*');
  await expect(find).toHaveValue('PS-*');
  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText(/^[12]\/2$/);
  await expect(page.getByText(/No searchable text on 1 page/)).toBeVisible();
  await page.getByRole('textbox', { name: 'Page range' }).fill('2');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('topnav-search-match-badge')).toHaveText('1/1');
  await page.getByRole('button', { name: 'PS-456', exact: true }).click();
  await expect(page.locator('[data-page="2"]').getByTestId('search-highlight-active')).toBeVisible();
});

test.describe('phone-width Find', () => {
  test.use({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });

  test('opens a results sheet and dismisses it on a result without losing the query', async ({ page }) => {
    await openFindPdf(page);
    await page.getByRole('button', { name: 'Find in document', exact: true }).tap();
    const find = page.getByRole('searchbox', { name: 'Find in document' });
    await find.fill('PS-456');
    await expect(page.getByTestId('topnav-search-match-badge')).toHaveText('1/1');
    await page.getByRole('button', { name: 'Show search results' }).tap();
    const results = page.getByRole('dialog', { name: 'Search results' });
    await expect(results).toBeVisible();
    await results.getByRole('button', { name: 'PS-456', exact: true }).tap();
    await expect(results).toHaveCount(0);
    await expect(find).toHaveValue('PS-456');
    await expect(page.locator('[data-page="2"]').getByTestId('search-highlight-active')).toBeVisible();
  });
});
