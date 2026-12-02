import { expect, test } from '@playwright/test';
import { degrees, PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('desktop Inspector stays docked and the Hand tool pans a later wide rotated page', async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 840 });
  await stubNativeFilePickers(page);
  await page.goto('./');

  const doc = await PDFDocument.create();
  const narrow = doc.addPage([450, 600]);
  narrow.drawText('FIRST PAGE');
  const wide = doc.addPage([800, 1500]);
  wide.setRotation(degrees(90));
  wide.drawText('WIDE SECOND PAGE');
  const fileChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await fileChooser).setFiles({
    name: 'mixed-width.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  });

  const viewport = page.getByRole('region', { name: 'PDF viewport' });
  const inspector = page.getByTestId('inspector-panel');
  const widths = () => viewport.evaluate(el => [el.clientWidth, el.scrollWidth]);
  await expect(viewport).toBeVisible();
  const originalWidth = (await widths())[0];
  await expect.poll(async () => {
    const v = (await viewport.boundingBox())!;
    const i = (await inspector.boundingBox())!;
    return i.x >= v.x + v.width - 1;
  }).toBe(true);
  await page.getByRole('button', { name: 'Collapse inspector' }).click();
  const expand = page.getByRole('button', { name: 'Expand inspector' });
  await expect(expand).toBeVisible();
  await expect.poll(async () => (await widths())[0]).toBeGreaterThan(originalWidth);
  const v = (await viewport.boundingBox())!;
  expect((await expand.boundingBox())!.x).toBeGreaterThanOrEqual(v.x + v.width - 1);
  await expand.click();
  await expect(page.getByRole('button', { name: 'Collapse inspector' })).toBeVisible();
  await page.getByRole('button', { name: /^Page 2\b/ }).click();
  await expect(page.locator('[data-page="2"] canvas').first()).toBeVisible();
  const [client, full] = await widths();
  expect(full - client).toBeGreaterThan(250);

  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  const bounds = (await viewport.boundingBox())!;
  const y = bounds.y + 140;
  await page.mouse.move(bounds.x + 330, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 100, y - 40, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBeGreaterThan(150);
  await expect(page.getByRole('textbox', { name: /Page 2 of 2/ })).toBeVisible();

  // Trackpad / horizontal wheel uses the same actual scroll element.
  await viewport.evaluate(el => { el.scrollLeft = 0; });
  await page.mouse.wheel(165, 0);
  await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBeGreaterThan(100);
  await viewport.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(() => viewport.evaluate(el => (
    Math.abs(el.scrollWidth - el.clientWidth - el.scrollLeft)
  ))).toBeLessThan(2);
});
