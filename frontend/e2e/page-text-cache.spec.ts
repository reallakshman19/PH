import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('keeps selectable text and source indexes while reusing the worker read across zoom and revisit', async ({ page }) => {
  await stubNativeFilePickers(page);
  await page.addInitScript(() => {
    const stats = { reads: [] as number[] };
    (window as Window & { pageTextStats: typeof stats }).pageTextStats = stats;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker, message: { action?: string; data?: { pageIndex?: number } }, transfer: Transferable[] = [],
    ) {
      if (message?.action === 'GetTextContent' && typeof message.data?.pageIndex === 'number') {
        stats.reads.push(message.data.pageIndex);
      }
      post.call(this, message, transfer);
    };
  });
  await page.goto('./');

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 12; n++) {
    const sheet = doc.addPage([600, 900]);
    for (let row = 0; row < (n === 4 ? 90 : 1); row++) {
      sheet.drawText(`Sheet ${n}, row ${row + 1}`, { x: 40, y: 860 - row * 9, size: 7, font });
    }
  }
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({ name: 'text-cache.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });

  const input = page.locator('input[aria-label^="Page "][inputmode="numeric"]');
  const text = page.locator('[data-page="4"] [data-text-item]');
  const jump = async (pageNumber: number) => {
    await input.fill(String(pageNumber));
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-label', `Page ${pageNumber} of 12`);
    await expect(page.locator(`[data-page="${pageNumber}"] [data-text-item]`).first()).toBeAttached();
  };
  const snapshot = () => text.evaluateAll((nodes) => nodes.map(
    (node) => [node.getAttribute('data-existing-text-source-index'), node.textContent],
  ));
  await jump(4);
  const original = await snapshot();
  expect(original.filter(([, value]) => value?.trim())).toHaveLength(90);
  const size = await text.first().evaluate((node) => Number.parseFloat((node as HTMLElement).style.fontSize));
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => text.first().evaluate(
    (node) => Number.parseFloat((node as HTMLElement).style.fontSize),
  )).toBeGreaterThan(size);
  expect(await snapshot()).toEqual(original);

  await jump(12);
  await expect(text).toHaveCount(0);
  await jump(4);
  expect(await snapshot()).toEqual(original);
  expect(await page.evaluate(() => (window as Window & { pageTextStats?: { reads: number[] } })
    .pageTextStats?.reads.filter((pageIndex) => pageIndex === 3).length)).toBe(1);
});
