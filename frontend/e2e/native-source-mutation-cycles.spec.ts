import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { measureViewportMotion } from './fixtures/viewportMotion';

test.use({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' });

const labels = Array.from({length: 10}, (_, i) => 'SOURCE ROW ' + String(i + 1).padStart(2, '0'));
const x = 100, pageWidth = 612;
const y = (i: number) => 710 - i * 45;

async function fixture() {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([pageWidth, 792]);
  const second = pdf.addPage([pageWidth, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  labels.forEach((text, i) => first.drawText(text, { x, y: y(i), font, size: 14 }));
  second.drawText('UNAFFECTED SECOND PAGE', { x, y: 710, font, size: 14 });
  return pdf.save();
}
async function open(page: Page, bytes: Uint8Array) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await chooser).setFiles({ name: 'native-cycles.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}
async function save(page: Page) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click()]);
  return Uint8Array.from(await readFile((await download.path())!));
}
async function snapshot(bytes: Uint8Array) {
  const reader = await getDocument({ data: bytes.slice() }).promise;
  try {
    expect(reader.numPages).toBe(2);
    const page = await reader.getPage(1);
    return (await page.getTextContent()).items.flatMap(item => 'str' in item && item.str.trim()
      ? [{ text: item.str, x: item.transform[4], y: item.transform[5] }] : []);
  } finally { await reader.destroy(); }
}
async function streams(bytes: Uint8Array, index: number) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(index), key = PDFName.of('Contents');
  const raw = page.node.lookup(key);
  const entries = raw instanceof PDFArray ? raw.asArray() : [page.node.get(key)!];
  return entries.map(ref => Array.from(decodePDFRawStream(doc.context.lookup(ref, PDFRawStream)).decode()));
}

for (const operation of ['move', 'edit'] as const) {
  test('ten native ' + operation + ' commits with individual saved PDF readback', async ({ page },testInfo) => {
    test.setTimeout(240_000);
    const source = await fixture();
    const untouched = await streams(source, 1);
    await open(page, source);
    const surface = page.locator('[data-page="1"]');
    const items = surface.locator('[data-existing-text-native-id]');
    const expected = await snapshot(source);
    expect(expected).toHaveLength(10);
    for (let i = 0; i < 10; i++) {
      await expect(items).toHaveCount(10);
      const item = items.nth(i);
      await item.scrollIntoViewIfNeeded();
      const box = await item.boundingBox();
      const id = await item.getAttribute('data-existing-text-native-id');
      if (!box || !id) throw Error('Missing current source identity');
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
      const field = page.getByTestId('inline-existing-text-input');
      await expect(field).toHaveValue(labels[i]);
      if (operation === 'edit') {
        const replacement = labels[i].replace('SOURCE', 'EDIT');
        await field.fill(replacement);
        await measureViewportMotion(page,testInfo,{pageNumber:1,label:'native-edit-'+i},async()=>{
          await field.press('Enter');
          await expect(page.getByText('Text replaced natively', {exact: true}).last()).toBeVisible();
          await expect(items.nth(i)).not.toHaveAttribute('data-existing-text-native-id', id);
          await expect(surface.locator('canvas[data-raster-current]')).toHaveAttribute('data-raster-current','true');
        });
        expected[i].text = replacement;
      } else {
        await field.press('Escape');
        const frame = surface.getByTestId('frame-drag-body');
        await expect(frame).toBeVisible();
        await expect(frame.locator('.animate-spin')).toHaveCount(0);
        const drag = await frame.boundingBox(), sheet = await surface.boundingBox();
        if (!drag || !sheet) throw Error('Missing native frame geometry');
        const dx = 12 * sheet.width / pageWidth;
        await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
        await page.mouse.down();
        await page.mouse.move(drag.x + drag.width / 2 + dx, drag.y + drag.height / 2, {steps: 9});
        await measureViewportMotion(page,testInfo,{pageNumber:1,label:'native-move-'+i},async()=>{
          await page.mouse.up();
          await expect(page.getByText('Text frame moved', {exact: true}).last()).toBeVisible();
          await expect(items.nth(i)).not.toHaveAttribute('data-existing-text-native-id', id);
          await expect(surface.locator('canvas[data-raster-current]')).toHaveAttribute('data-raster-current','true');
        });
        expected[i].x += 12;
      }
      await expect(items.nth(i)).not.toHaveAttribute('data-existing-text-native-id', id);
      const bytes = await save(page);
      const actual = await snapshot(bytes);
      expect(actual).toHaveLength(10);
      for (const [j, row] of actual.entries()) {
        expect(row.text).toBe(expected[j].text);
        expect(row.x).toBeCloseTo(expected[j].x, 0);
        expect(row.y).toBeCloseTo(expected[j].y, 2);
      }
      expect(await streams(bytes, 1)).toEqual(untouched);
      // Reopening each committed result proves persisted state rather than
      // measuring an in-memory overlay. The next cycle uses that saved PDF.
      await open(page, bytes);
    }
  });
}
