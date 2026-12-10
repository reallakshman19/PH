import { expect, test, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { captureStructuralViewport } from './fixtures/structuralViewport';

test.use({ viewport: { width: 1440, height: 900 } });

async function openFixture(page: Page, source: 'sample' | 'picked PDF') {
  await stubNativeFilePickers(page);
  await page.goto('./');
  if (source === 'sample') {
    await page.getByRole('button', { name: 'Try Sample PDF', exact: true }).click();
    return;
  }

  const pdf = await PDFDocument.create();
  for (let n = 1; n <= 8; n++) {
    const sheet = pdf.addPage([595, 950]);
    sheet.drawText(`History fixture page ${n}`, { x: 50, y: 855, size: 22 });
    sheet.drawRectangle({ x: 80, y: 730, width: 35 * n, height: 30 + 8 * n, color: rgb(n / 8, 0.3, 0.7) });
    if (n === 4) {
      const note = pdf.context.obj({
        Type: 'Annot', Subtype: 'Text', PDFHubType: PDFString.of('comment'), P: sheet.ref, NM: PDFString.of('middle-page-note'),
        Contents: PDFString.of('Native note belongs to original page four'),
        Rect: [150, 800, 174, 824],
      });
      sheet.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(note)]));
    }
  }
  const pending = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await (await pending).setFiles({
    name: 'delete-undo-history.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  });
}

const pageNumber = (page: Page) => page.locator('input[aria-label^="Page "][inputmode="numeric"]');
const surface = (page: Page, n: number) => page.locator(`[data-page="${n}"]`);
const textLayer = (page: Page, n: number) => surface(page, n).locator('[data-text-item]');
const noteOnPage = (page: Page, n: number) => surface(page, n).locator('[data-annotation-type="comment"]');

async function expectPage(page: Page, n: number, total: number) {
  await expect(pageNumber(page)).toHaveAttribute('aria-label', `Page ${n} of ${total}`);
  await expect(surface(page, n).locator('canvas').first()).toBeInViewport({ ratio: 0.25 });
}

async function goToPage(page: Page, n: number, total: number) {
  await pageNumber(page).fill(String(n));
  await pageNumber(page).press('Enter');
  await expectPage(page, n, total);
}

async function pageTopInViewport(page: Page, n: number) {
  return surface(page, n).evaluate((element) =>
    element.getBoundingClientRect().top - element.closest('[data-vlist-wrapper]')!.getBoundingClientRect().top);
}

async function readThumbnail(page: Page, n: number) {
  const image = page.locator(`#thumbnail-${n} img`);
  return image.evaluateAll(([element]) => {
    const img = element as HTMLImageElement | undefined;
    if (!img?.complete || !img.naturalWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return canvas.toDataURL();
  });
}

for (const source of ['sample', 'picked PDF'] as const) {
  test(`restores the deleted sheet without moving off the surviving one (${source})`, async ({ page }) => {
    test.setTimeout(55_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => { errors.push(error.message); });
    await openFixture(page, source);
    await expectPage(page, 1, 8);
    await goToPage(page, 4, 8);
    await expect(textLayer(page, 4).first()).toBeAttached();
    const originalText = await textLayer(page, 4).allTextContents();
    let originalThumb: string | null = null;
    if (source === 'picked PDF') {
      await expect(textLayer(page, 4).first()).toHaveText('History fixture page 4');
      await expect(noteOnPage(page, 4)).toHaveCount(1);
      await expect.poll(async () => {
        originalThumb = await readThumbnail(page, 4);
        return originalThumb !== null;
      }).toBe(true);
    }

    await page.getByRole('tab', { name: 'Organize', exact: true }).click();
    const continuity=await captureStructuralViewport(page);
    await page.getByRole('button', { name: 'Delete selected or current pages', exact: true }).click();
    await page.getByRole('dialog', { name: 'Delete page?' })
      .getByRole('button', { name: 'Delete page', exact: true }).click();
    await expectPage(page, 4, 7);
    await continuity.assertRetained();
    await expect(textLayer(page, 4).first()).toBeAttached();
    await expect.poll(() => textLayer(page, 4).allTextContents()).not.toEqual(originalText);
    const survivingText = await textLayer(page, 4).allTextContents();
    let survivingThumb: string | null = null;
    if (source === 'picked PDF') {
      await expect(textLayer(page, 4).first()).toHaveText('History fixture page 5');
      await expect(noteOnPage(page, 4)).toHaveCount(0);
      await expect.poll(async () => {
        survivingThumb = await readThumbnail(page, 4);
        return survivingThumb !== null && survivingThumb !== originalThumb;
      }).toBe(true);
    }

    let survivingTop: number | null = null;
    if (source === 'picked PDF') {
      const viewport = await page.locator('[data-vlist-wrapper]').boundingBox();
      if (!viewport) throw new Error('PDF viewport is unavailable');
      const startingTop = await pageTopInViewport(page, 4);
      await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 180);
      await page.mouse.wheel(0, 148);
      await expect.poll(() => pageTopInViewport(page, 4)).toBeLessThan(startingTop - 100);
      survivingTop = await pageTopInViewport(page, 4);
    }

    const undo = page.getByTitle('Undo', { exact: true });
    const redo = page.getByTitle('Redo', { exact: true });
    await undo.click();
    // Original page five survives the delete. Undo restores page four ahead
    // of it, so the same visible sheet is now physically page five again.
    await expectPage(page, 5, 8);
    await continuity.assertRetained();
    await expect.poll(() => textLayer(page, 5).allTextContents()).toEqual(survivingText);
    await expect(redo).toBeEnabled();
    if (survivingTop !== null) {
      const targetTop = survivingTop;
      await expect.poll(async () => Math.abs(await pageTopInViewport(page, 5) - targetTop)).toBeLessThan(12);
    }

    await goToPage(page, 4, 8);
    await expect.poll(() => textLayer(page, 4).allTextContents()).toEqual(originalText);
    if (source === 'picked PDF') {
      await expect(noteOnPage(page, 4)).toHaveCount(1);
      await expect.poll(() => readThumbnail(page, 4)).toBe(originalThumb);
    }

    await goToPage(page, 5, 8);
    await redo.click();
    await expectPage(page, 4, 7);
    await continuity.assertRetained();
    await continuity.dispose();
    await expect.poll(() => textLayer(page, 4).allTextContents()).toEqual(survivingText);
    await expect(redo).toBeDisabled();
    if (source === 'picked PDF') {
      await expect(noteOnPage(page, 4)).toHaveCount(0);
      await expect.poll(() => readThumbnail(page, 4)).toBe(survivingThumb);
      await undo.click();
      await expectPage(page, 5, 8);
      await page.getByRole('tab', { name: 'File', exact: true }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const savedBytes = await readFile(await (await download).path());
      const saved = await PDFDocument.load(savedBytes);
      expect(saved.getPageCount()).toBe(8);
      const annotations = saved.getPage(3).node.Annots();
      expect(annotations?.size()).toBe(1);
      const note = annotations?.lookup(0, PDFDict);
      expect(note?.lookup(PDFName.of('NM'), PDFString, PDFHexString).decodeText()).toBe('middle-page-note');
      expect(note?.lookup(PDFName.of('Contents'), PDFString, PDFHexString).decodeText())
        .toBe('Native note belongs to original page four');
      expect(saved.getPage(4).node.Annots()?.size() ?? 0).toBe(0);

      // Verify the saved file as a new session rather than relying on recovery
      // overlays left behind by the document under test.
      const fresh = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const reopened = await fresh.newPage();
        await stubNativeFilePickers(reopened);
        const appUrl = page.url();
        await reopened.goto(appUrl);
        const input = reopened.waitForEvent('filechooser');
        await reopened.getByRole('button', { name: 'Browse Files', exact: true }).click();
        await (await input).setFiles({ name: 'reopened-delete-undo.pdf', mimeType: 'application/pdf', buffer: savedBytes });
        await expectPage(reopened, 1, 8);
        await goToPage(reopened, 4, 8);
        await expect(textLayer(reopened, 4).first()).toHaveText('History fixture page 4');
        await expect(noteOnPage(reopened, 4)).toHaveCount(1);
      } finally {
        await fresh.close();
      }
    }
    expect(errors).toEqual([]);
  });
}
