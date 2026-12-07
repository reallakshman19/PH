import { expect, test, type Page } from '@playwright/test';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const drawing = (page: Page) => page.locator('[data-page="1"]');
const arcs = (page: Page) => page.getByRole('combobox', { name: 'Cloud arcs' });
const cloudPaths = (page: Page) => drawing(page).locator('[data-annotation-type="shape-cloud"] path[data-cloud-arc-style]');
const k = PDFName.of;

async function open(page: Page, bytes: Uint8Array) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'cloud-arcs.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(drawing(page).locator('canvas')).toBeVisible({ timeout: 20_000 });
}
async function place(page: Page, style: 'concave' | 'convex', top: number) {
  const choice = page.getByRole('button', { name: 'Cloud', exact: true });
  if (!await arcs(page).isVisible()) await choice.click();
  const select = arcs(page);
  await select.selectOption(style);
  const target = drawing(page).getByTestId('annotation-creation-hit-target');
  const box = await target.boundingBox();
  if (!box) throw new Error('Cloud drawing surface not available');
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * top);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.46, box.y + box.height * (top + 0.15), { steps: 6 });
  const preview = drawing(page).getByTestId('annotation-placement-layer').locator(':scope > svg > path');
  await expect(preview).toHaveAttribute('d', /^M .+ C /);
  const previewD = await preview.getAttribute('d');
  await page.mouse.up();
  const path = cloudPaths(page).and(drawing(page).locator(`path[data-cloud-arc-style="${style}"]`));
  await expect(path).toHaveAttribute('d', /^M .+ C /);
  const previewTokens = previewD!.split(' ');
  const committedTokens = (await path.getAttribute('d'))!.split(' ');
  expect(committedTokens).toHaveLength(previewTokens.length);
  // Browser mousemove and mouseup can differ by one CSS pixel of rounding.
  // Assert the entire path, allowing only that final endpoint quantization.
  for (let i = 0; i < previewTokens.length; i++) {
    if (['M', 'C', 'Z'].includes(previewTokens[i])) expect(committedTokens[i]).toBe(previewTokens[i]);
    else expect(Math.abs(Number(committedTokens[i]) - Number(previewTokens[i]))).toBeLessThan(1.1);
  }
  for (const d of [previewTokens, committedTokens]) {
    if (style === 'concave') expect(Number(d[5])).toBeGreaterThan(Number(d[2]));
    else expect(Number(d[5])).toBeLessThan(Number(d[2]));
  }
}
async function save(page: Page): Promise<Uint8Array> {
  await page.getByRole('tab', { name: 'File' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  const stream = await download.createReadStream();
  if (!stream) throw new Error('Download unavailable');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  await download.delete();
  return new Uint8Array(Buffer.concat(chunks));
}
async function readCurves(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const list = doc.getPage(0).node.lookup(k('Annots'), PDFArray);
  return Array.from({ length: list.size() }, (_, index) => {
    const form = list.lookup(index, PDFDict).lookup(k('AP'), PDFDict).lookup(k('N'), PDFStream);
    const stream = new TextDecoder().decode(decodePDFRawStream(form as PDFRawStream).decode());
    const lines = stream.split('\n');
    const readY = (op: string) => Number(lines.find((line) => line.endsWith(' ' + op))?.split(' ')[1]);
    return readY('c') - readY('m');
  });
}

test('Draw Cloud previews opposite arc directions and exports both as editable native PDF clouds', async ({ page, browser }) => {
  const blank = await PDFDocument.create();
  blank.addPage([400, 450]);
  await open(page, await blank.save());
  await page.getByRole('tab', { name: 'Draw' }).click();
  await page.getByRole('button', { name: 'Cloud', exact: true }).click();
  await expect(arcs(page)).toHaveValue('concave');
  await expect(arcs(page).getByRole('option', { name: 'Convex (outward)' })).toHaveCount(1);
  await place(page, 'concave', 0.12);
  await place(page, 'convex', 0.4);
  await expect(cloudPaths(page)).toHaveCount(2);
  const saved = await save(page);
  const directions = await readCurves(saved);
  expect(directions).toHaveLength(2);
  expect(directions[0]).toBeLessThan(0);
  expect(directions[1]).toBeGreaterThan(0);

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await open(reopened, saved);
    await expect(drawing(reopened).locator('[data-annotation-type="shape-cloud"]')).toHaveCount(2);
    expect(await readCurves(await save(reopened))).toEqual(directions);
  } finally {
    await fresh.close();
  }
});
