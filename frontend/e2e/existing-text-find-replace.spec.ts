import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });

test('PDF Find & Replace saves grouped selected edits and preserves a shared Form draft', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([380, 440]);
  first.drawText('MARK MARK MARK', { x: 45, y: 345, size: 14, font });
  const second = pdf.addPage([380, 440]);
  const leaf = pdf.context.register(pdf.context.flateStream('BT /F 14 Tf 1 0 0 1 0 8 Tm (MARK FORM) Tj ET\n', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 140, 40], Resources: { Font: { F: font.ref } },
  }));
  const form = pdf.context.register(pdf.context.flateStream('/Leaf Do\n', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 140, 40], Resources: { XObject: { Leaf: leaf } },
  }));
  second.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Shared: form } }));
  second.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    'q 1 0 0 1 45 330 cm /Shared Do Q\nq 1 0 0 1 190 230 cm /Shared Do Q\n',
  )));

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'grouped-find-and-replace.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.getByTitle('PDF text', { exact: true }).click();
  await page.getByRole('button', { name: 'Find & Replace in PDF', exact: true }).click();
  await page.getByTestId('find-query-input').fill('MARK');
  await page.getByTestId('replace-text-input').fill('NEW');
  await page.getByRole('button', { name: 'Find All', exact: true }).click();
  const matches = page.getByTestId('find-matches-list').getByRole('checkbox');
  await expect(matches).toHaveCount(5);
  await matches.nth(1).uncheck(); // keep the middle occurrence in the first text show.
  await matches.nth(4).uncheck(); // do not edit the second invocation of the Form.
  await page.getByRole('button', { name: 'Replace Selected (3)', exact: true }).click();

  const unresolved = page.getByTestId('unresolved-text-replacements');
  await expect(unresolved).toContainText('Original: MARK FORM');
  await expect(unresolved).toContainText('Draft: NEW FORM');
  await expect(page.getByText(/2 selected matches changed/)).toBeVisible();
  await unresolved.getByRole('button', { name: 'Retry replacement', exact: true }).click();
  await expect(page.getByText('Replacement draft retained', { exact: true })).toBeVisible();
  await unresolved.getByRole('button', { name: 'Keep as editable correction', exact: true }).click();
  await expect(page.getByText('Editable correction saved', { exact: true })).toBeVisible();
  await expect(unresolved).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  // Dismiss the retained-draft notice before continuing the save/reopen checks.
  await page.getByRole('alert').filter({ hasText: 'Replacement draft retained' })
    .getByRole('button', { name: 'Dismiss notification', exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project', exact: true }).click(),
  ]);
  const project = await JSZip.loadAsync(await readFile((await saved.path())!));
  const elements = JSON.parse(await project.file('writer-elements.json')!.async('string'));
  expect(elements).toEqual([expect.objectContaining({ type: 'textCallout', pageIndex: 1, plainText: 'NEW FORM' })]);
  const original = await project.file('original.pdf')!.async('uint8array');
  const reopened = await getDocument({ data: Uint8Array.from(original), useSystemFonts: true }).promise;
  try {
    const extract = async (index: number) => (await (await reopened.getPage(index)).getTextContent()).items
      .filter(item => 'str' in item && item.str.trim()).map(item => ({ text: item.str, position: item.transform.slice(4) }));
    expect(await extract(1)).toEqual([{ text: 'NEW MARK NEW', position: [45, 345] }]);
    expect(await extract(2)).toEqual([
      { text: 'MARK FORM', position: [45, 338] }, { text: 'MARK FORM', position: [190, 238] },
    ]);
  } finally {
    await reopened.destroy();
  }
});
