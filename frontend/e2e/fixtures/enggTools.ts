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

export async function engineeringTools(page: Page) {
  const group = page.getByRole('group', { name: 'Engineering tools' });
  if (!(await group.isVisible())) await openEnggTools(page);
  return group;
}

export async function openCanvasWorkspace(page: Page) {
  const canvas = page.getByRole('region', { name: 'Canvas V3 workspace', exact: true });
  if (!(await canvas.isVisible())) {
    await (await engineeringTools(page)).getByRole('button', { name: 'Canvas', exact: true }).click();
  }
  await expect(canvas).toBeVisible();
  return canvas;
}

export async function openCanvasPdfTools(page: Page) {
  const canvas = await openCanvasWorkspace(page);
  const port = canvas.getByTestId('pdf-vector-port-panel');
  if (!(await port.isVisible())) await canvas.getByRole('button', { name: 'PDF tools', exact: true }).click();
  await expect(port).toBeVisible();
  return canvas;
}

export async function openCanvasPdfSources(page: Page) {
  const canvas = await openCanvasWorkspace(page);
  const sources = canvas.getByRole('region', { name: 'Source Regions', exact: true });
  if (!(await sources.isVisible())) await canvas.getByRole('button', { name: 'PDF sources', exact: true }).click();
  await expect(sources).toBeVisible();
  return sources;
}

export async function openMtoTakeoff(page: Page) {
  const takeoff = page.getByRole('region', { name: 'MTO Takeoff', exact: true });
  await (await engineeringTools(page)).getByRole('button', { name: 'MTO Takeoff', exact: true }).click();
  await expect(takeoff).toBeVisible();
  return takeoff;
}
