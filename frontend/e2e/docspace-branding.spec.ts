import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`DocSpace displays the chosen icon and name at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('./');
    await expect(page).toHaveTitle('DocSpace');
    await expect(page.locator('meta[name=application-name]')).toHaveAttribute('content', 'DocSpace');
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'DocSpace');
    const icon = page.getByTestId('docspace-brand-icon');
    await expect(icon).toBeVisible();
    await expect(icon.locator('..')).toHaveAttribute('aria-label', 'DocSpace');
    await expect.poll(() => icon.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(128);
    const favicon = await page.locator('link[rel="icon"]').evaluate((node: HTMLLinkElement) => node.href);
    expect(favicon).toBe(await icon.evaluate((node: HTMLImageElement) => node.currentSrc));
    expect(new URL(favicon).pathname).toMatch(/\/docspace-icon\.png$/);
    const response = await page.request.get(favicon);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toMatch(/^image\/png\b/);
    await expect(page.getByText('DocSpace', { exact: true }).first()).toBeVisible();
  });
}
