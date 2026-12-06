import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`DocPlane displays the chosen icon and name at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('./');
    await expect(page).toHaveTitle('DocPlane');
    const icon = page.getByTestId('docspace-brand-icon');
    await expect(icon).toBeVisible();
    await expect(icon.locator('..')).toHaveAttribute('aria-label', 'DocPlane');
    await expect.poll(() => icon.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(128);
    const favicon = await page.locator('link[rel="icon"]').evaluate((node: HTMLLinkElement) => node.href);
    expect(favicon).toBe(await icon.evaluate((node: HTMLImageElement) => node.currentSrc));
    expect(new URL(favicon).pathname).toMatch(/\/docplane-icon\.png$/);
    const response = await page.request.get(favicon);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toMatch(/^image\/png\b/);
    await expect(page.getByText('DocPlane', { exact: true }).first()).toBeVisible();
  });
}
