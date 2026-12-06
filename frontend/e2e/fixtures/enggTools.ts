import { expect, type Page } from '@playwright/test';

export async function openEnggTools(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole('tab', { name: 'More', exact: true }).click();
  }
  const engg = page.getByRole('tab', { name: 'Engg', exact: true });
  const automate = page.getByRole('tab', { name: 'Automate', exact: true });
  await expect(engg).toHaveCount(1);
  await expect(automate).toHaveCount(1);
  expect(await engg.evaluate((element) => element.nextElementSibling?.getAttribute('aria-label') ??
    element.nextElementSibling?.textContent?.trim())).toBe('Automate');
  await engg.click();
  return page.getByRole('group', { name: 'Engineering tools' });
}
