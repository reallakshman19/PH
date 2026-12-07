import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });

async function openPdf(page: Page, buffer: Buffer) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'next-line-text.pdf', mimeType: 'application/pdf', buffer });
  await page.getByTitle('PDF text', { exact: true }).click();
  return page.getByTestId('existing-text-span-select');
}

test('Apply and Save preserve neighbouring lines after editing both PDF next-line operators', async ({ page }) => {
  const doc = await PDFDocument.create();
  const source = doc.addPage([360, 480]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  source.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref } }));
  const stream = doc.context.flateStream(
    `BT /F 12 Tf 1 0 0 1 60 400 Tm 24 TL (ORIGINAL FIRST) '
0.5 0.25 (ORIGINAL SECOND) "
T* (UNCHANGED THIRD) Tj ET\n`,
  );
  source.node.set(PDFName.of('Contents'), doc.context.register(stream));
  const select = await openPdf(page, Buffer.from(await doc.save()));

  for (const [before, after] of [['ORIGINAL FIRST', 'EDITED FIRST'], ['ORIGINAL SECOND', 'EDITED SECOND']]) {
    const option = select.locator('option').filter({ hasText: before });
    await expect(option).toHaveCount(1);
    await select.selectOption((await option.getAttribute('value'))!);
    await page.getByTestId('existing-text-replacement-input').fill(after);
    await page.getByTestId('existing-text-apply-btn').click();
    await expect(select.locator('option').filter({ hasText: after })).toHaveCount(1);
    await expect(select.locator('option').filter({ hasText: before })).toHaveCount(0);
  }
  await expect(select.locator('option').filter({ hasText: 'UNCHANGED THIRD' })).toHaveCount(1);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    (await editableCopyAction(page)).click(),
  ]);
  const reopened = await page.context().newPage();
  const reopenedSelect = await openPdf(reopened, await readFile((await saved.path())!));
  for (const text of ['EDITED FIRST', 'EDITED SECOND', 'UNCHANGED THIRD']) {
    await expect(reopenedSelect.locator('option').filter({ hasText: text })).toHaveCount(1);
  }
  await expect(reopenedSelect.locator('option').filter({ hasText: 'ORIGINAL' })).toHaveCount(0);
});
