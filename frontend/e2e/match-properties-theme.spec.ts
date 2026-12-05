import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

function luminance(color: string) {
  const values = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)?.slice(1).map(Number);
  if (!values) throw Error(`Expected an opaque RGB colour: ${color}`);
  const linear = values.map(value => {
    const component = value / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

for (const theme of ['light', 'dark'] as const) {
  test(`Match Properties dropdowns follow the ${theme} app theme against the opposite system theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
    await page.addInitScript(value => localStorage.setItem('theme', value), theme);
    await stubNativeFilePickers(page);
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 400]);
    await page.goto('./');
    const [file] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Browse Files' }).click(),
    ]);
    await file.setFiles({ name: 'theme.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
    await page.getByRole('tab', { name: 'Annotate' }).click();
    await page.getByRole('button', { name: 'Property tools and settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Annotation property tools' });
    const selects = dialog.locator('select');
    await expect(selects).toHaveCount(4);
    for (const select of await selects.all()) await expect(select).toHaveCSS('color-scheme', theme);
    const colors = await dialog.locator('select, select option').evaluateAll(nodes => nodes.map(node => {
      const { color, backgroundColor } = getComputedStyle(node);
      return { color, backgroundColor };
    }));
    expect(colors.length).toBeGreaterThan(20);
    for (const { color, backgroundColor } of colors) {
      const text = luminance(color);
      const popup = luminance(backgroundColor);
      expect((Math.max(text, popup) + 0.05) / (Math.min(text, popup) + 0.05)).toBeGreaterThanOrEqual(4.5);
      expect(text > popup).toBe(theme === 'dark');
    }
    const property = dialog.getByRole('combobox', { name: 'Property to replace' });
    await property.selectOption('fontWeight');
    await expect(property).toHaveValue('fontWeight');
  });
}
