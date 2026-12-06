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

export async function openEngineeringWorkspaceTools(page: Page) {
  const group = page.getByRole('group', { name: 'Engineering tools' });
  if (!(await group.isVisible())) await openEnggTools(page);
  const toggle = group.getByRole('button', { name: 'Workspace tools', exact: true });
  await expect(toggle).toBeEnabled();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const toolbar = page.getByRole('toolbar', { name: 'Engineering workspace tools' });
  await expect(toolbar).toBeVisible();
  return toolbar;
}

export async function openCanvasAndMto(page: Page) {
  const toolbar = await openEngineeringWorkspaceTools(page);
  await toolbar.getByRole('button', { name: 'Open Canvas & MTO', exact: true }).click();
}
