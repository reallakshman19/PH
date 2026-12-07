import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });

test('editing one nested shared PDF object leaves the other occurrence and page unchanged', async ({ page }) => {
  const source = await PDFDocument.create();
  const first = source.addPage([620, 560]);
  const second = source.addPage([620, 560]);
  const font = await source.embedFont(StandardFonts.Helvetica);
  const leaf = source.context.register(source.context.flateStream(
    'BT /F 14 Tf 1 0 0 1 24 24 Tm (ORIGINAL FORM LABEL) Tj [-3000] TJ (KEEP CURSOR) Tj ET\n',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 270, 85], Resources: { Font: { F: font.ref } } },
  ));
  const parent = source.context.register(source.context.flateStream('q 1 .15 .1 1 18 22 cm /Inner Do Q\n', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 135], Matrix: [0.8, 0.6, -0.6, 0.8, 0, 0],
    Resources: { XObject: { Inner: leaf } },
  }));
  const resources = source.context.register(source.context.obj({ XObject: { F1: parent } }));
  const stream = source.context.register(source.context.flateStream(
    'q 1 0 0 1 96 338 cm /F1 Do Q\nq 1 0 0 1 346 138 cm /F1 Do Q\n',
  ));
  for (const sheet of [first, second]) {
    sheet.node.set(PDFName.of('Resources'), resources);
    sheet.node.set(PDFName.of('Contents'), stream);
  }
  const pdf = await source.save();

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'nested-shared-text.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
  await page.getByTitle('PDF text', { exact: true }).click();
  const select = page.getByTestId('existing-text-span-select');
  const repeated = select.locator('option').filter({ hasText: 'ORIGINAL FORM LABEL' });
  await expect(repeated).toHaveCount(2);
  await select.selectOption((await repeated.first().getAttribute('value'))!);
  await page.getByTestId('existing-text-replacement-input').fill('New Form');
  await page.getByTestId('existing-text-apply-btn').click();
  await expect(select.locator('option').filter({ hasText: 'New Form' })).toHaveCount(1);
  await expect(repeated).toHaveCount(1);
  await expect(page.getByText('Editable correction saved', { exact: true })).toHaveCount(0);
  await expect(page.getByTitle('Undo', { exact: true })).toBeEnabled();
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (await editableCopyAction(page)).click(),
  ]);
  const saved = new Uint8Array(await readFile((await download.path())!));
  const inspect = async (data: Uint8Array, pageNumber: number) => {
    const reopened = await getDocument({ data: data.slice(), useSystemFonts: true }).promise;
    try {
      return (await (await reopened.getPage(pageNumber)).getTextContent()).items
        .filter(item => 'str' in item && item.str.trim())
        .map(item => ({ text: item.str, transform: item.transform }));
    } finally { await reopened.destroy(); }
  };
  const prior = await inspect(pdf, 1);
  const after = await inspect(saved, 1);
  expect(after).toEqual(prior.map((item, index) => index === 0 ? { ...item, text: 'New Form' } : item));
  expect(await inspect(saved, 2)).toEqual(await inspect(pdf, 2));
});
