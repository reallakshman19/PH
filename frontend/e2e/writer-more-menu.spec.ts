import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

for (const width of [1304, 390]) {
  test(`Writer More opens outside the toolbar and can open a project at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await stubNativeFilePickers(page);
    await page.goto('./');
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
    ]);
    await picker.setFiles({ name: 'writer-menu.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
    if (width < 768) await page.getByTestId('mobile-bottom-bar').getByRole('tab', { name: 'More', exact: true }).click();
    await page.getByRole('tab', { name: 'Write', exact: true }).click();

    const more = page.locator('[data-writer-v2-toolbar]').getByRole('button', { name: 'More', exact: true });
    const menu = page.getByRole('menu', { name: 'More Writer tools and exports' });
    const openProject = menu.getByRole('menuitem', { name: 'Open Project', exact: true });
    await more.click();
    await expect(menu).toBeVisible();
    await expect.poll(() => openProject.evaluate((item) => {
      const rect = item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), { timeout: 3000 }).toBe(true);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.getByRole('menuitem', { name: 'Editable PDF' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(openProject).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.press('Enter');
    await page.getByRole('region', { name: 'PDF viewport' }).click({ position: { x: 8, y: 8 } });
    await expect(menu).toHaveCount(0);

    await more.click();
    const [projectPicker] = await Promise.all([
      page.waitForEvent('filechooser'),
      openProject.click(),
    ]);
    expect(projectPicker.isMultiple()).toBe(false);
    await expect(menu).toHaveCount(0);
    await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  });
}
