import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`DocPlane displays the chosen icon and name at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('./');
    await expect(page).toHaveTitle('DocPlane');
    await expect(page.locator('meta[name=application-name]')).toHaveAttribute('content', 'DocPlane');
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'DocPlane');
    const icon = page.getByTestId('docspace-brand-icon');
    await expect(icon).toBeVisible();
    await expect(icon.locator('..')).toHaveAttribute('aria-label', 'DocPlane');
    await expect.poll(() => icon.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(128);
    const favicon = await page.locator('link[rel="icon"]').evaluate((node: HTMLLinkElement) => node.href);
    expect(favicon).toBe(await icon.evaluate((node: HTMLImageElement) => node.currentSrc));
    expect(new URL(favicon).pathname).toMatch(/\/docplane-icon\.png$/);
    const response = await page.request.get(favicon);
    expect(response.ok()).toBe(true);
    expect(createHash('sha256').update(await response.body()).digest('hex')).toBe('b8926955e9ff99000fb2eb248174c808f2d8da30f38d17f03c209152868ba0bf');
    expect(response.headers()['content-type']).toMatch(/^image\/png\b/);
    await expect(page.getByText('DocPlane', { exact: true }).first()).toBeVisible();
  });
}
