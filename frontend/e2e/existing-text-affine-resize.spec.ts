import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1050 } });

test('Resize wraps rotated text on its own baseline and saves unchanged neighboring text', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 500]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const text = 'Resize this angled heading without moving the nearby label';
  sheet.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F: font.ref } }));
  sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    `BT /F 12 Tf 0.8 0.6 -0.6 0.8 100 230 Tm (${text}) Tj
1 0 0 1 77 190 Tm (CONTROL LABEL) Tj ET\n`,
  )));
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'rotated-resize.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.getByTitle('PDF text', { exact: true }).click();
  const select = page.getByTestId('existing-text-span-select');
  const option = select.locator('option').filter({ hasText: text.slice(0, 38) });
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute('value'))!);
  const surface = page.locator('[data-page="1"]');
  const handle = surface.getByTestId('frame-resize-east');
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const boxPage = (await surface.boundingBox())!;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const displacement = 150 * boxPage.width / 500;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - displacement * 0.8, start.y + displacement * 0.6, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByText('Text frame resized', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), (await editableCopyAction(page)).click(),
  ]);
  const reopened = await getDocument({ data: new Uint8Array(await readFile((await download.path())!)), useSystemFonts: true }).promise;
  try {
    const items = (await (await reopened.getPage(1)).getTextContent()).items.filter(item => 'str' in item && item.str.trim());
    const lines = items.filter(item => item.str !== 'CONTROL LABEL');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map(item => item.str).join(' ')).toBe(text);
    for (const line of lines) {
      expect(line.transform[0]).toBeCloseTo(9.6);
      expect(line.transform[1]).toBeCloseTo(7.2);
      expect(line.transform[2]).toBeCloseTo(-7.2);
      expect(line.transform[3]).toBeCloseTo(9.6);
    }
    expect(items.find(item => item.str === 'CONTROL LABEL')?.transform.slice(4)).toEqual([77, 190]);
  } finally {
    await reopened.destroy();
  }
});
