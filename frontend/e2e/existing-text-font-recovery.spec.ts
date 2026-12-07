import { editableCopyAction } from './fixtures/fileRecovery';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });

test('uses a shipped PDF font only for missing Greek, Cyrillic and engineering glyphs', async ({ page }) => {
  const source = 'SOURCE LABEL';
  const suffix = ' ΔЖé±';
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([500, 500]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F: font.ref } }));
  sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(
    `0.25 0.4 0.6 rg BT /F 14 Tf 1 0 0.18 1 72 360 Tm (${source}) Tj
1 0 0 1 72 280 Tm (UNRELATED CONTROL) Tj ET\n`,
  )));
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'sheared-source-label.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await page.getByTitle('PDF text', { exact: true }).click();
  const select = page.getByTestId('existing-text-span-select');
  const option = select.locator('option').filter({ hasText: source });
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute('value'))!);
  await page.getByTestId('existing-text-replacement-input').fill(source + suffix);
  await page.getByTestId('existing-text-apply-btn').click();
  await expect(select.locator('option').filter({ hasText: 'ΔЖé±' })).toHaveCount(1);
  await expect(page.getByText('Editable correction saved', { exact: true })).toHaveCount(0);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    (await editableCopyAction(page)).click(),
  ]);
  const bytes = new Uint8Array(await readFile((await saved.path())!));
  const savedDoc = await PDFDocument.load(bytes);
  const fonts = savedDoc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
  expect(fonts?.lookup(PDFName.of('F'), PDFDict).get(PDFName.of('BaseFont'))?.toString()).toBe('/Helvetica');
  const alias = fonts?.keys().find(key => key.decodeText().startsWith('PDFHubEdit'));
  expect(alias).toBeDefined();
  expect(fonts?.lookup(alias!, PDFDict).get(PDFName.of('Subtype'))?.toString()).toBe('/Type0');

  const reopened = await getDocument({ data: bytes.slice(), useSystemFonts: true }).promise;
  try {
    const items = (await (await reopened.getPage(1)).getTextContent()).items.filter(item => 'str' in item);
    expect(items.map(item => item.str).join('')).toContain(source + suffix);
    const original = items.find(item => item.str === source);
    expect(original?.transform[0]).toBe(14);
    expect(original?.transform[2]).toBeCloseTo(2.52);
    expect(original?.transform.slice(4)).toEqual([72, 360]);
    expect(items.find(item => item.str === 'UNRELATED CONTROL')?.transform.slice(4)).toEqual([72, 280]);
  } finally {
    await reopened.destroy();
  }
});
