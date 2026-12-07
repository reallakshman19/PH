import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const launcher = (page: Page) => page.getByRole('button', { name: 'Open Command Palette' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Command Palette' });
const search = (page: Page) => dialog(page).getByRole('combobox', { name: 'Search app commands' });
const command = (page: Page, name: RegExp) => dialog(page).getByRole('option', { name });

async function openPdf(page: Page) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 320]).drawText('Command acceptance check', { x: 30, y: 180 });
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'Commands.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}

test('keeps focus inside the palette, restores it on Escape and hides PDF-only actions until a PDF is open', async ({ page }) => {
  await page.goto('./');
  await launcher(page).click();
  await expect(search(page)).toBeFocused();
  await expect(command(page, /^Open CAD drawing/)).toBeVisible();
  await expect(command(page, /^Open PDF/)).toHaveAttribute('aria-selected', 'true');
  await search(page).press('ArrowDown');
  await expect(command(page, /^New blank document/)).toHaveAttribute('aria-selected', 'true');
  await search(page).press('ArrowUp');
  await expect(command(page, /^Open PDF/)).toHaveAttribute('aria-selected', 'true');
  await search(page).fill('ocr');
  await expect(dialog(page).getByRole('status')).toHaveText('No matching commands for this workspace.');
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    await expect(dialog(page).locator(':focus')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(launcher(page)).toBeFocused();
});

test('finds Engg actions by synonyms and opens the actual MTO crop workflow', async ({ page }) => {
  await openPdf(page);
  await launcher(page).click();
  await search(page).fill('bill of materials');
  await expect(command(page, /^Read MTO/)).toHaveAttribute('aria-selected', 'true');
  await search(page).press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('heading', { name: /Read MTO: drag around the material table/ })).toBeVisible();
  await page.getByRole('region', { name: 'Select PDF area' }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await launcher(page).click();
  await search(page).fill('find in document');
  await search(page).press('Enter');
  await expect(page.getByRole('searchbox', { name: 'Find in document' })).toBeFocused();
});

test('opens the existing CAD and recovery file pickers directly from the palette', async ({ page }) => {
  await openPdf(page);
  for (const [query, expected] of [['open CAD', 'Open CAD drawing file'], ['import recovery', 'Recovery data file']]) {
    await launcher(page).click();
    await search(page).fill(query);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), search(page).press('Enter')]);
    expect(await picker.element().getAttribute('aria-label')).toBe(expected);
    await expect(dialog(page)).toBeHidden();
  }
});

test.describe('phone-width commands', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('touch can launch the palette, choose Chart to Table and cancel the crop', async ({ page }) => {
    await openPdf(page);
    await launcher(page).tap();
    await search(page).fill('digitize');
    await command(page, /^Chart to Table/).tap();
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole('heading', { name: /Chart to Table: drag around the chart and axes/ })).toBeVisible();
    await page.getByRole('region', { name: 'Select PDF area' }).getByRole('button', { name: 'Cancel', exact: true }).tap();
    await expect(page.getByTestId('guided-crop-page-1')).toHaveCount(0);
  });
});
