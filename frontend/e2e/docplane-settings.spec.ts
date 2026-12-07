import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function openPdf(page: Page) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files' }).click();
  await (await picker).setFiles({
    name: 'settings-regression.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}

test('desktop appearance follows the device, remains synchronized across tabs and survives reload', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await openPdf(page);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme-choice', 'system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('theme'))).toBeNull();
  const header = page.getByTestId('top-nav').locator(':scope > div').first();
  const headerPaint = () => header.evaluate((node) => getComputedStyle(node).backgroundColor);
  const lightPaint = await headerPaint();
  const moon = page.getByRole('button', { name: 'Switch to dark theme' });
  await moon.click();
  await expect(root).toHaveClass(/\bdark\b/);
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await expect.poll(headerPaint).not.toBe(lightPaint);
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(root).not.toHaveClass(/\bdark\b/);
  await expect.poll(headerPaint).toBe(lightPaint);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await settings.focus();
  await settings.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'Light', exact: true })).toBeChecked();
  await dialog.getByRole('radio', { name: 'System', exact: true }).check();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(root).toHaveAttribute('data-theme-choice', 'system');
  await expect(dialog.getByRole('radio', { name: 'System', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(settings).toBeFocused();
  await expect.poll(headerPaint).not.toBe(lightPaint);
  const sibling = await context.newPage();
  await sibling.goto('./');
  await sibling.evaluate(() => localStorage.setItem('theme', 'light'));
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(root).toHaveAttribute('data-theme-choice', 'light');
  await expect.poll(headerPaint).toBe(lightPaint);
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
  await sibling.close();
});

test('desktop panels restore user widths and reset from both hidden to the true defaults', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPdf(page);
  const group = page.locator('.guided-canvas-shell');
  const measure = () => group.evaluate((element) => ['sidebar', 'inspector'].map((id) => {
    const panel = element.querySelector<HTMLElement>(`[id="${id}"]`)!;
    const visiblePanelWidths = [...element.querySelectorAll<HTMLElement>('[data-panel]')]
      .reduce((sum, item) => sum + item.getBoundingClientRect().width, 0);
    if (visiblePanelWidths <= 0) throw new Error('No workspace panel layout');
    return Math.round(100 * panel.getBoundingClientRect().width / visiblePanelWidths);
  }));
  await expect.poll(measure).toEqual([16, 18]);
  const handles = group.getByRole('separator');
  await handles.first().focus();
  await page.keyboard.press('ArrowRight');
  await handles.last().focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await measure()).every((width, i) => Math.abs(width - [16, 18][i]) >= 1)).toBe(true);
  const customized = await measure();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const left = dialog.getByRole('checkbox', { name: 'Show sidebar' });
  const right = dialog.getByRole('checkbox', { name: 'Show inspector' });
  await left.uncheck();
  await right.uncheck();
  await expect.poll(measure).toEqual([0, 0]);
  await left.check();
  await right.check();
  await expect.poll(measure).toEqual(customized);
  await left.uncheck();
  await right.uncheck();
  await expect.poll(measure).toEqual([0, 0]);
  await dialog.getByRole('button', { name: 'Reset layout' }).click();
  await expect.poll(measure).toEqual([16, 18]);
  await expect(left).toBeChecked();
  await expect(right).toBeChecked();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect.poll(measure).toEqual([16, 18]);
  await expect(page.getByTestId('sidebar-panel')).toBeVisible();
  await expect(page.getByTestId('inspector-panel')).toBeVisible();
});

test('theme remains interactive when storage refuses the setting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    const methods = ['getItem', 'setItem', 'removeItem'] as const;
    for (const method of methods) {
      const original = Storage.prototype[method] as (this: Storage, key: string, value?: string) => unknown;
      Object.defineProperty(Storage.prototype, method, { configurable: true, value: function (this: Storage, key: string, value?: string) {
        if (key === 'theme') throw new DOMException('Disabled for test', 'SecurityError');
        return original.call(this, key, value);
      } });
    }
  });
  await openPdf(page);
  const root = page.locator('html');
  await page.getByTestId('theme-toggle').click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('theme-toggle').click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Light', exact: true })).toBeChecked();
});

test('Settings are reachable and fit the phone workspace with no desktop panel controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openPdf(page);
  const trigger = page.getByRole('button', { name: 'Settings', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: 'Dark', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(dialog.getByRole('checkbox', { name: 'Show sidebar' })).toHaveCount(0);
  await dialog.getByRole('navigation', { name: 'Settings sections' }).getByText('Workspace').click();
  await expect(dialog.getByText(/Side-by-side desktop panels/)).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(320);
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
