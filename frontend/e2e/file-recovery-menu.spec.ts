import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

for (const width of [1440, 320]) {
  test(`File keeps Recovery last and cleanup under … More at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await stubNativeFilePickers(page);
    await page.goto('.');
    const pdf = await PDFDocument.create();
    pdf.addPage([320, 320]);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await chooser.setFiles({ name: 'recovery-menu.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    if (width < 768) await page.getByRole('tab', { name: 'More', exact: true }).click();
    await page.getByRole('tab', { name: 'File', exact: true }).click();

    const recovery = page.getByRole('button', { name: 'Recovery', exact: true });
    const more = page.getByRole('button', { name: '… More', exact: true });
    const panel = page.getByRole('dialog', { name: 'File Recovery', exact: true });
    await expect(recovery).toBeEnabled();
    await expect(page.getByRole('group', { name: 'File controls', exact: true }).getByRole('button').last()).toHaveAccessibleName('Recovery');
    await expect(page.getByRole('button', { name: 'Download editable copy', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Clean unused assets', exact: true })).toHaveCount(0);
    await recovery.focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: 'Download editable copy', exact: true })).toBeFocused();
    await expect(panel.getByRole('button', { name: 'Download recovery data', exact: true })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Import recovery data', exact: true })).toBeEnabled();
    await expect(panel.getByRole('button', { name: 'Recover Writer draft', exact: true })).toBeEnabled();
    const box = await panel.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(recovery).toBeFocused();
    await more.click();
    const fileMore = page.getByRole('dialog', { name: 'File More', exact: true });
    await expect(fileMore.getByRole('button', { name: 'Clean unused assets', exact: true })).toBeFocused();
    await expect(fileMore.getByRole('button', { name: 'Import recovery data', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    if (width === 1440) {
      await more.click();
      await fileMore.getByRole('button', { name: 'Clean unused assets', exact: true }).click();
      await expect(page.getByText('Native resource cleanup', { exact: true })).toBeVisible();
      await expect(fileMore).toHaveCount(0);
    }
    await recovery.click();
    await panel.getByRole('button', { name: 'Recover Writer draft', exact: true }).click();
    await expect(page.getByText('No saved Writer draft was found for this document in this browser.')).toBeVisible();
    await recovery.click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download editable copy', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('recovery-menu-editable.pdf');
  });
}
