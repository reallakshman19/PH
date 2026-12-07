import { editableCopyAction } from './fixtures/fileRecovery';
import { openEngineeringWorkspaceTools } from './fixtures/enggTools';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('a missing Canvas module does not reload the workspace or discard pending markup', async ({ page }) => {
  await stubNativeFilePickers(page);
  let blocked = 0;
  await page.route((url) => /\/Cad3DWorkspace(?:-[\w-]+\.js|\.tsx)$/.test(url.pathname), async (route) => {
    blocked += 1;
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'old release bundle is unavailable' });
  });
  await page.goto('./');
  const doc = await PDFDocument.create();
  doc.addPage([360, 480]);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'canvas-recovery.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await expect((await editableCopyAction(page))).toBeEnabled();
  await page.getByRole('tab', { name: 'Annotate', exact: true }).click();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const surface = page.locator('[data-page="1"]').first();
  await surface.click({ position: { x: 180, y: 190 } });
  const note = surface.getByText('New note', { exact: true });
  await expect(note).toBeVisible();
  const canvas = (await openEngineeringWorkspaceTools(page)).getByRole('button', { name: '3D Canvas' });
  expect(blocked).toBe(0);
  await canvas.click();
  await expect(page.getByRole('alert').filter({ hasText: '3D Canvas couldn’t load' })).toBeVisible();
  expect(blocked).toBe(1);
  await page.getByRole('button', { name: 'Return to 2D' }).click();
  await expect(note).toBeVisible();
  await expect(canvas).toBeFocused();
});
