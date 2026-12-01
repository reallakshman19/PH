import { expect, test, type Download, type Page } from '@playwright/test';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const label = 'Output receipt test sheet';
const pageNumber = (page: Page) => page.locator('input[aria-label^="Page "][inputmode="numeric"]');

async function fixture() {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText('Neighbor one');
  const target = pdf.addPage([500, 700]);
  target.setRotation(degrees(90));
  target.drawText(label, { x: 100, y: 500 });
  const square = pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [80, 460, 340, 540],
    P: target.ref, C: [1, 0, 0], BS: { W: 2, S: 'S' }, NM: PDFString.of('synthetic-square'),
  });
  target.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(square)]));
  pdf.addPage([400, 600]).drawText('Neighbor three');
  return pdf.save();
}

async function open(page: Page, bytes: Uint8Array, name: string, picker?: 'NotAllowedError' | 'AbortError') {
  if (picker) {
    await page.addInitScript((kind) => {
      delete window.showOpenFilePicker;
      window.showSaveFilePicker = async () => { throw new DOMException('Simulated picker outcome', kind); };
    }, picker);
  } else {
    await stubNativeFilePickers(page);
  }
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files', exact: true }).click(),
  ]);
  await chooser.setFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(pageNumber(page)).toHaveAttribute('aria-label', /^Page 1 of /);
}

async function output(download: Download) {
  const stream = await download.createReadStream();
  if (!stream) throw new Error('Download did not produce a readable PDF');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return new Uint8Array(Buffer.concat(chunks));
}

const journeys = [
  { name: 'flattened PDF', tab: 'File', button: 'Export flattened PDF', file: 'copy-source-annotated.pdf' },
  { name: 'Extract', tab: 'Organize', button: 'Extract selected or current pages', file: 'extract-pages-2.pdf' },
] as const;

for (const journey of journeys) {
  for (const picker of ['NotAllowedError', 'AbortError'] as const) {
    test(`${journey.name}: ${picker} does not falsely confirm file receipt`, async ({ page, browser }) => {
      const downloads: Download[] = [];
      page.on('download', (download) => downloads.push(download));
      await open(page, await fixture(), 'copy-source.pdf', picker);
      await pageNumber(page).fill('2');
      await pageNumber(page).press('Enter');
      await expect(pageNumber(page)).toHaveAttribute('aria-label', 'Page 2 of 3');
      await page.getByRole('tab', { name: journey.tab, exact: true }).click();
      const click = () => page.getByRole('button', { name: journey.button, exact: true }).click();

      if (picker === 'AbortError') {
        await click();
        await expect(page.getByText(/^(Export|Extraction) Cancelled$/)).toBeVisible();
        expect(downloads).toHaveLength(0);
      } else {
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), click()]);
        expect(download.suggestedFilename()).toBe(journey.file);
        const bytes = await output(download);
        expect(downloads).toHaveLength(1);
        await expect(page.getByText('Download Started', { exact: true })).toBeVisible();
        await expect(page.getByText(/browser file receipt cannot be verified/)).toBeVisible();

        const extracted = journey.name === 'Extract';
        const pdf = await PDFDocument.load(bytes);
        expect(pdf.getPageCount()).toBe(extracted ? 1 : 3);
        const index = extracted ? 0 : 1;
        const target = pdf.getPage(index);
        expect(target.getRotation().angle).toBe(90);
        expect(target.getSize()).toEqual({ width: 500, height: 700 });
        const annotations = target.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
        if (extracted) {
          expect(annotations?.size()).toBe(1);
          expect(annotations?.lookup(0, PDFDict).get(PDFName.of('Subtype'))?.toString()).toBe('/Square');
        } else {
          expect(annotations?.size() ?? 0).toBe(0);
          expect(target.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict).keys().length).toBeGreaterThan(0);
        }
        const fresh = await browser.newContext();
        try {
          const reopened = await fresh.newPage();
          await open(reopened, bytes, journey.file);
          if (!extracted) {
            await pageNumber(reopened).fill('2');
            await pageNumber(reopened).press('Enter');
          }
          await expect(reopened.locator(`[data-page="${index + 1}"] [data-text-item]`).filter({ hasText: new RegExp('^' + label + '$') })).toBeAttached();
        } finally { await fresh.close(); }
      }

      await expect(pageNumber(page)).toHaveAttribute('aria-label', 'Page 2 of 3');
      await page.getByRole('tab', { name: 'Organize', exact: true }).click();
      await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
      await expect(page.getByText(/^(Pages Extracted|Exported Successfully)$/)).toHaveCount(0);
    });
  }
}


test('thumbnail Quick Save delivers the selected standalone PDF when the picker is denied', async ({ page, browser }) => {
  await open(page, await fixture(), 'copy-source.pdf', 'NotAllowedError');
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await page.locator('#thumbnail-2').click();
  await expect(pageNumber(page)).toHaveAttribute('aria-label', 'Page 2 of 3');
  await page.locator('#thumbnail-2').click({ button: 'right' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Quick Save Page 2 as PDF', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('copy-source_p2.pdf');
  await expect(page.getByText(/browser file receipt cannot be verified/)).toBeVisible();
  await expect(pageNumber(page)).toHaveAttribute('aria-label', 'Page 2 of 3');

  const bytes = await output(download);
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getRotation().angle).toBe(90);

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await open(reopened, bytes, 'quick-saved.pdf');
    await expect(reopened.locator('[data-page="1"] [data-text-item]').filter({ hasText: label })).toBeAttached();
  } finally { await fresh.close(); }
});
