import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const replacement = 'The new header has several more words for the drawing';
async function pdf(blocker: boolean | 'rule') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([360, 480]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref } }));
  const source = doc.context.register(doc.context.flateStream(
    '1 g 0 0 360 480 re f 0 g\nBT /F 12 Tf 1 0 0 1 60 380 Tm (OLD HEADER) Tj ET\n',
  ));
  const nearby = doc.context.register(doc.context.flateStream(
    '0 0 1 rg 220 300 20 15 re f\nBT /F 12 Tf 1 0 0 1 225 330 Tm (UNRELATED) Tj ET\n'
    + (blocker === 'rule' ? '45 372 150 1 re f\n' : blocker ? '140 381 10 5 re f\n' : ''),
  ));
  page.node.set(PDFName.of('Contents'), doc.context.obj([source, nearby]));
  return { bytes: Buffer.from(await doc.save()), nearby: nearby.toString() };
}

async function open(page: Page, file: { name: string; buffer: Buffer }) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files', exact: true }).click()]);
  await chooser.setFiles({ ...file, mimeType: 'application/pdf' });
  await page.getByTitle('PDF text', { exact: true }).click();
  const selection = page.getByTestId('existing-text-span-select');
  await expect(selection.locator('option').filter({ hasText: 'UNRELATED' })).toHaveCount(1);
  return selection;
}

async function inspectPreview(page: Page, name: string, bytes: Buffer) {
  const select = await open(page, { name, buffer: bytes });
  const source = select.locator('option').filter({ hasText: 'OLD HEADER' });
  await select.selectOption((await source.getAttribute('value'))!);
  await page.getByRole('button', { name: 'Reflow selected text', exact: true }).click();
  const panel = page.getByTestId('explicit-reflow-panel');
  await panel.getByRole('spinbutton', { name: 'Width (pt)' }).fill('128');
  await panel.getByRole('spinbutton', { name: 'Height (pt)' }).fill('73');
  await panel.getByRole('textbox', { name: 'Reflow text' }).fill(replacement);
  await panel.getByRole('button', { name: 'Preview reflow' }).click();
  return panel;
}

test('explicit reflow preview becomes a single native edit and reopens without the original text', async ({ page }, info) => {
  const input = await pdf(false);
  await writeFile(info.outputPath('source.pdf'), input.bytes);
  const panel = await inspectPreview(page, 'reflow.pdf', input.bytes);
  const preview = panel.getByTestId('explicit-reflow-preview');
  await expect(preview).toContainText(/\d lines · Helvetica/);
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await panel.getByRole('textbox', { name: 'Reflow text' }).fill(replacement + ' edited');
  await expect(preview).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Apply reflow' })).toBeEnabled();
  await panel.getByRole('textbox', { name: 'Reflow text' }).fill(replacement);
  await expect(preview).toHaveCount(0);
  await panel.getByRole('button', { name: 'Apply reflow' }).click();
  await expect(page.getByText('Text region reflowed', { exact: true })).toBeVisible();
  await expect(page.getByTitle('Undo', { exact: true })).toBeEnabled();

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download editable copy', exact: true }).click()]);
  const outputPath = info.outputPath('reflowed.pdf');
  await download.saveAs(outputPath);
  const bytes = await readFile(outputPath);
  const saved = await PDFDocument.load(bytes);
  const node = saved.getPage(0).node;
  const pageStreams = node.lookup(PDFName.of('Contents'), PDFArray);
  const originalIndex = pageStreams.asArray().findIndex(ref => ref.toString() === input.nearby);
  expect(originalIndex).toBeGreaterThan(0);
  const preserved = pageStreams.lookup(originalIndex);
  expect(preserved).toBeInstanceOf(PDFRawStream);
  expect(new TextDecoder().decode(decodePDFRawStream(preserved as PDFRawStream).decode())).toContain('225 330 Tm (UNRELATED) Tj');
  const resources = node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
  expect(resources.has(PDFName.of('PDFHubReflow1'))).toBe(true);
  const reopened = await page.context().newPage();
  const select = await open(reopened, { name: 'saved.pdf', buffer: bytes });
  await expect(select.locator('option').filter({ hasText: 'OLD HEADER' })).toHaveCount(0);
  const visibleOptions = await select.locator('option').allTextContents();
  const lines = visibleOptions.filter(line => line.includes(' —') && !line.includes('UNRELATED'));
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.map(line => line.split(' —')[0]).join(' ')).toBe(replacement);
  await reopened.close();

  // Wait until the downloaded save has finished loading its native model
  // before asking for history navigation.
  await expect(page.getByRole('button', { name: 'Download editable copy', exact: true })).toBeEnabled();
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(page.getByTestId('existing-text-span-select').locator('option').filter({ hasText: 'OLD HEADER' })).toHaveCount(1);
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
});

test('reflow warns about overlapping paint without blocking Apply or removing the drawing', async ({ page }) => {
  const input = await pdf(true);
  const panel = await inspectPreview(page, 'overlapping-reflow.pdf', input.bytes);
  await expect(panel.getByRole('status')).toContainText('Drawing paint touches the proposed text');
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Apply reflow' }).click();
  await expect(page.getByText('Text region reflowed', { exact: true })).toBeVisible();
  await expect(page.getByTitle('Undo', { exact: true })).toBeEnabled();
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download editable copy', exact: true }).click(),
  ]);
  const output = await readFile((await download.path())!);
  const saved = await PDFDocument.load(output);
  const streams = saved.getPage(0).node.lookup(PDFName.of('Contents'), PDFArray);
  const nearbyIndex = streams.asArray().findIndex(ref => ref.toString() === input.nearby);
  expect(nearbyIndex).toBeGreaterThan(0);
  const preserved = streams.lookup(nearbyIndex, PDFRawStream);
  expect(new TextDecoder().decode(decodePDFRawStream(preserved).decode())).toContain('140 381 10 5 re f');
});


test('reflow reserves clear baselines around a printed rule', async ({ page }) => {
  const input = await pdf('rule');
  const panel = await inspectPreview(page, 'ruled-reflow.pdf', input.bytes);
  await expect(panel.getByText('Line spacing increased to keep nearby PDF marks in place.')).toBeVisible();
  const lines = await panel.locator('svg text').evaluateAll(nodes => nodes.map(n => Number(n.getAttribute('y'))));
  expect(lines.length).toBeGreaterThan(1);
  expect(lines[1] - lines[0]).toBeGreaterThan(15);
  await panel.getByRole('button', { name: 'Apply reflow' }).click();
  await expect(page.getByText('Text region reflowed', { exact: true })).toBeVisible();
});
