import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Restore unsaved annotations?' });
const shapes = (page: Page) => page.locator('[data-page="1"] [data-annotation-type="shape-rect"]');
const sheet = (page: Page) => page.locator('[data-page="1"]');

async function pdfWithSavedMarkup() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 460]);
  const saved = pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [25, 325, 95, 375],
    C: [1, 0, 0], Border: [0, 0, 2], F: 4,
  });
  page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(saved)]));
  return Buffer.from(await pdf.save());
}

async function openOriginal(page: Page, bytes: Buffer) {
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'annotation-restore.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(sheet(page).locator('canvas').first()).toBeVisible();
}

// Wait for the real debounced IndexedDB write; don't add a fixed sleep or
// seed the feature's inputs by bypassing the production annotation tool.
async function expectCachedShapes(page: Page, expected: number) {
  await expect.poll(() => page.evaluate(async () => {
    const request = indexedDB.open('DocCraftAnnotations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      if (!db.objectStoreNames.contains('annotations')) return 0;
      const result = db.transaction('annotations', 'readonly').objectStore('annotations').getAll();
      const snapshots = await new Promise<{ annotations: { type: string }[] }[]>((resolve, reject) => {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error);
      });
      return Math.max(0, ...snapshots.map(snapshot => snapshot.annotations.filter(item => item.type === 'shape-rect').length));
    } finally { db.close(); }
  })).toBe(expected);
}

test('reopening keeps the original annotations until recovery is explicitly accepted', async ({ page }) => {
  const pdf = await pdfWithSavedMarkup();
  await stubNativeFilePickers(page);
  page.on('dialog', async browserDialog => {
    if (browserDialog.type() === 'beforeunload') await browserDialog.accept();
    else await browserDialog.dismiss();
  });
  await openOriginal(page, pdf);
  await expect(shapes(page)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);
  await expectCachedShapes(page, 1);

  // A clean, already-cached source does not trigger a recovery prompt.
  await openOriginal(page, pdf);
  await expect(shapes(page)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);

  await page.getByRole('tab', { name: 'Draw' }).click();
  await page.getByRole('button', { name: 'Rectangle', exact: true }).click();
  const target = sheet(page).getByTestId('annotation-creation-hit-target');
  const box = await target.boundingBox();
  if (!box) throw new Error('Drawing surface unavailable');
  await page.mouse.move(box.x + 110, box.y + 165);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 215, { steps: 6 });
  await page.mouse.up();
  await expect(shapes(page)).toHaveCount(2);
  await expectCachedShapes(page, 2);

  await openOriginal(page, pdf);
  await expect(dialog(page)).toBeVisible();
  await expect(shapes(page)).not.toHaveCount(2);
  await dialog(page).getByRole('button', { name: 'Open as saved', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(shapes(page)).toHaveCount(1);
  await expectCachedShapes(page, 2);

  await openOriginal(page, pdf);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(shapes(page)).toHaveCount(1);

  await openOriginal(page, pdf);
  await expect(dialog(page)).toBeVisible();
  await expect(shapes(page)).not.toHaveCount(2);
  await dialog(page).getByRole('button', { name: 'Restore annotations', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(shapes(page)).toHaveCount(2);

  const other = await PDFDocument.create();
  other.addPage([420, 460]);
  await openOriginal(page, Buffer.from(await other.save()));
  await expect(dialog(page)).toHaveCount(0);
  await expect(shapes(page)).toHaveCount(0);
});
