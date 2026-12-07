import { test, expect, type Download } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { buildTestPdf } from './fixtures/testPdf';

test.describe('Option A Core Workflows E2E', () => {
  test('verifies Organize More tools, Command Palette actions, Print dispatch, and Bookmark /Outlines persistence', async ({
    page,
  }) => {
    await stubNativeFilePickers(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Browse Files' }).waitFor({ state: 'visible' });

    const pdfBytes = await buildTestPdf({
      bodyLines: ['Option A E2E Baseline Document'],
    });

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({
      name: 'option-a-e2e.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdfBytes),
    });
    await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 15_000 });

    // 1. Command Palette surfaces Print & hidden Organize tools
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command Palette' });
    await expect(palette).toBeVisible();
    const command = (name: RegExp) => palette.getByRole('option', { name });
    await expect(command(/^Print\s*, File$/i)).toBeVisible();
    await expect(command(/^Bates numbering\s*, Organize$/i)).toBeVisible();
    await expect(command(/^Crop margins\s*, Organize$/i)).toBeVisible();
    await expect(command(/^Normalize page size\s*, Organize$/i)).toBeVisible();
    await expect(command(/^Collate with PDF\s*, Organize$/i)).toBeVisible();
    await command(/^Print\s*, File$/i).click();
    await expect(palette).toBeHidden();
    const palettePrint = page.getByRole('dialog', { name: 'Print PDF' });
    await expect(palettePrint.getByText(/Print PDF ready/)).toBeVisible({ timeout: 15_000 });
    await palettePrint.getByRole('button', { name: 'Cancel', exact: true }).click();

    // 2. Switch to Organize mode, open More menu, and launch Bates Numbering cleanly
    await page.getByRole('tab', { name: 'Organize' }).click();
    await page.getByTestId('toolbar-organize-more-btn').click();
    const moreMenu = page.getByTestId('toolbar-organize-more-menu');
    await expect(moreMenu).toBeVisible();
    await expect(page.getByTestId('organize-menu-bates')).toBeVisible();
    await expect(page.getByTestId('organize-menu-crop')).toBeVisible();
    await expect(page.getByTestId('organize-menu-normalize')).toBeVisible();
    await expect(page.getByTestId('organize-menu-collate')).toBeVisible();

    await page.getByTestId('organize-menu-bates').click();
    await expect(page.getByText(/Bates Numbering/i)).toBeVisible();
    await page.getByRole('button', { name: /Apply Stamp to/i }).click();
    await expect(page.getByText(/Bates Numbering Complete/i)).toBeVisible({ timeout: 10_000 });

    // 3. The toolbar prepares a real PDF in-place and exposes an explicit download.
    await page.getByRole('tab', { name: 'File' }).click();
    await page.getByTestId('toolbar-print-btn').click();
    const printDialog = page.getByRole('dialog', { name: 'Print PDF' });
    await expect(printDialog.getByText(/Print PDF ready/)).toBeVisible({ timeout: 15_000 });
    const [printDownload] = await Promise.all([
      page.waitForEvent('download'),
      printDialog.getByRole('button', { name: 'Download print PDF' }).click(),
    ]);
    const printPath = await printDownload.path();
    expect(printPath).toBeTruthy();
    expect((await PDFDocument.load(await readFile(printPath!))).getPageCount()).toBe(1);

    // 3b. While on File mode, launch Crop Margins from Command Palette and confirm auto-switch to Organize opens dialog
    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    await command(/^Crop margins\s*, Organize$/i).click();
    const cropPanel = page.getByRole('dialog', { name: 'Crop pages' });
    await expect(cropPanel).toBeVisible({ timeout: 10_000 });
    await cropPanel.getByRole('button', { name: 'Close crop panel' }).click();

    // 4. Add a custom bookmark, switch to File mode, export flattened PDF -> verify native /Outlines persisted
    await page.getByRole('button', { name: 'Bookmarks' }).click();
    await page.getByPlaceholder('Page 1').fill('Summary Bookmark §1');
    await page.getByRole('button', { name: 'Add Bookmark' }).click();
    await expect(page.getByText('Summary Bookmark §1')).toBeVisible();

    const downloads: Download[] = [];
    page.on('download', (d) => downloads.push(d));
    await page.getByRole('tab', { name: 'File' }).click();
    await page.getByRole('button', { name: 'Export flattened PDF' }).click();
    await expect.poll(() => downloads.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    const exportedPath = await downloads[0]!.path();
    expect(exportedPath).toBeTruthy();
    const exportedBytes = await readFile(exportedPath as string);
    const exportedDoc = await PDFDocument.load(exportedBytes, { updateMetadata: false });
    const outlines = exportedDoc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
    expect(outlines).toBeDefined();
    expect(outlines?.lookupMaybe(PDFName.of('Count'), PDFNumber)?.asNumber()).toBe(1);
  });

  test('keeps Redaction, Compliance and the CAD Takeoff shortcut in mobile More Actions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const mobileBar = page.getByTestId('mobile-bottom-bar');
    await expect(mobileBar).toBeVisible();

    await mobileBar.getByRole('tab', { name: /More/i }).click();
    await expect(page.getByText('More Actions')).toBeVisible();
    await expect(page.getByTestId('mobile-open-redaction-tab')).toBeVisible();
    await expect(page.getByTestId('mobile-open-compliance-tab')).toBeVisible();
    await expect(page.getByTestId('mobile-open-takeoff-tab')).toBeVisible();

    await page.getByTestId('mobile-open-redaction-tab').click();
    await expect(page.getByTestId('mobile-back-to-more-actions')).toBeVisible();
    await expect(page.getByRole('button', { name: /Draw Redaction Box/i })).toBeVisible();
    await expect(page.getByTitle('Takeoff', { exact: true })).toHaveCount(0);

    await page.getByTestId('mobile-back-to-more-actions').click();
    await expect(page.getByText('More Actions')).toBeVisible();
  });
});
