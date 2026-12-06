import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 } });

type Color = [number, number, number];
const red: Color = [255, 0, 0];
const green: Color = [0, 255, 0];
const blue: Color = [0, 0, 255];
const magenta: Color = [255, 0, 255];
const yellow: Color = [255, 255, 0];

async function coloredPdf(colors: Color[], labels: string[] = []) {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  for (const [index, [r, g, b]] of colors.entries()) {
    const sheet = pdf.addPage([360, 480]);
    sheet.drawRectangle({ x: 0, y: 0, width: 360, height: 480, color: rgb(r / 255, g / 255, b / 255) });
    if (labels[index]) sheet.drawText(labels[index], { x: 40, y: 400, size: 14 });
  }
  return Buffer.from(await pdf.save());
}

async function openBytes(page: Page, buffer: Buffer, name: string) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name, mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
}

async function openPdf(page: Page, colors = [red, green, blue]) {
  await openBytes(page, await coloredPdf(colors), 'primary.pdf');
  await expectThumbnail(page, 1, red);
}

async function assertCompactPages(page: Page) {
  const display = page.getByRole('button', { name: 'Thumbnail display and filters' });
  await display.click();
  await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await display.click();
}

const thumbnail = (page: Page, number: number) => page.locator(`#thumbnail-${number}`);
const pageCounter = (page: Page, count: number) => page.getByRole('textbox', { name: new RegExp(`Page \\d+ of ${count}$`) });

async function recordThumbnailAnimations(page: Page) {
  await page.evaluate(() => {
    document.documentElement.dataset.animatedThumbnails = '';
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      const frames = (animation.effect as KeyframeEffect | null)?.getKeyframes();
      if (this.id.startsWith('thumbnail-') && Number(frames?.at(-1)?.opacity) === 0) {
        document.documentElement.dataset.animatedThumbnails += `${this.id} `;
      }
      return animation;
    };
  });
}

async function expectThumbnail(page: Page, number: number, color: Color) {
  await expect.poll(() => thumbnail(page, number).evaluate((card) => {
    const image = card.querySelector('img');
    if (!image?.complete || image.naturalWidth === 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, Math.floor(image.naturalWidth / 2), Math.floor(image.naturalHeight / 2), 1, 1, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => channel > 128 ? 255 : 0);
  }), { timeout: 12_000 }).toEqual(color);
}

test('cross-document clipboard paste commits once when activated twice while pending', async ({ page }) => {
  await openBytes(page, await coloredPdf([magenta]), 'clipboard-donor.pdf');
  await expectThumbnail(page, 1, magenta);
  await thumbnail(page, 1).click({ button: 'right' });
  await page.getByText('Copy Page', { exact: true }).click();
  await expect(page.getByText('Pages Copied', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Open PDF', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'clipboard-target.pdf', mimeType: 'application/pdf', buffer: await coloredPdf([red, green]) });
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 1, red);
  await thumbnail(page, 1).click({ button: 'right' });
  const paste = page.getByRole('button', { name: 'Paste 1 Page(s) After', exact: true });
  await paste.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });

  await expect(page.getByText('Pages Pasted', { exact: true })).toBeVisible();
  await expect(pageCounter(page, 3)).toBeVisible();
  await expectThumbnail(page, 2, magenta);
  await expectThumbnail(page, 3, green);
  await expect(page.getByText('Paste Failed', { exact: true })).toHaveCount(0);
  const { PDFDocument } = await import('pdf-lib');
  expect((await PDFDocument.load(await saveEditableCopy(page))).getPageCount()).toBe(3);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 2, green);
});

test('Insert PDF After refreshes the inserted and shifted page thumbnails', async ({ page }) => {
  await openPdf(page);
  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, blue);

  await thumbnail(page, 2).click({ button: 'right' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('Insert PDF After...', { exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'donor.pdf', mimeType: 'application/pdf', buffer: await coloredPdf([magenta, yellow]) });
  const dialog = page.getByRole('dialog', { name: 'Insert Pages from PDF' });
  await dialog.getByRole('button', { name: 'Insert Pages', exact: true }).click();
  await expect(pageCounter(page, 5)).toBeVisible();

  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, magenta);
  await expectThumbnail(page, 4, yellow);
  const pageField = pageCounter(page, 5);
  await pageField.fill('5');
  await pageField.press('Enter');
  await expectThumbnail(page, 5, blue);
});

test('Insert PDF After uses the chosen non-first donor sheet through Save and reopen', async ({ page, browser }) => {
  await openBytes(page, await coloredPdf([red, green, blue], ['Source first', 'Source target', 'Source last']), 'source.pdf');
  await expectThumbnail(page, 2, green);
  await thumbnail(page, 2).click();
  await expect(pageCounter(page, 3)).toHaveValue('2');
  await thumbnail(page, 2).click({ button: 'right' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('Insert PDF After...', { exact: true }).click(),
  ]);
  await chooser.setFiles({
    name: 'range-donor.pdf',
    mimeType: 'application/pdf',
    buffer: await coloredPdf([magenta, yellow], ['Excluded donor first', 'Selected donor second']),
  });
  const dialog = page.getByRole('dialog', { name: 'Insert Pages from PDF' });
  await dialog.getByRole('radio', { name: 'Selected pages or range' }).check();
  await dialog.getByRole('textbox', { name: 'Custom page range' }).fill('2');
  await dialog.getByRole('button', { name: 'Insert Pages', exact: true }).click();
  const current = pageCounter(page, 4);
  await expect(current).toHaveValue('2');
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, yellow);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download editable copy', exact: true }).click(),
  ]);
  expect(await download.failure()).toBeNull();
  await expect(current).toHaveValue('2');

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await openBytes(reopened, await readFile(await download.path()), 'reopened-insert.pdf');
    await expect(pageCounter(reopened, 4)).toBeVisible();
    await expectThumbnail(reopened, 1, red);
    await expectThumbnail(reopened, 2, green);
    await expectThumbnail(reopened, 3, yellow);
    const counter = pageCounter(reopened, 4);
    await counter.fill('3');
    await counter.press('Enter');
    await expect(reopened.locator('[data-page="3"] [data-text-item]').first()).toHaveText('Selected donor second');
    await counter.fill('4');
    await counter.press('Enter');
    await expectThumbnail(reopened, 4, blue);
    await expect(reopened.locator('[data-page="4"] [data-text-item]').first()).toHaveText('Source last');
  } finally {
    await fresh.close();
  }
});

test('Organize Delete confirms the page, cancels cleanly and animates confirmed removal', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await thumbnail(page, 2).click();
  await recordThumbnailAnimations(page);

  const remove = page.getByRole('button', { name: 'Delete selected or current pages' });
  const dialog = page.getByRole('dialog', { name: 'Delete page?' });
  await remove.click();
  await expect(dialog).toContainText('Page 2 will be removed');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(pageCounter(page, 3)).toBeVisible();
  await expectThumbnail(page, 2, green);
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', '');

  await remove.click();
  await dialog.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', 'thumbnail-2 ');
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, blue);
});

test('Thumbnail context menu confirms and animates every selected page', async ({ page }) => {
  await openPdf(page, [red, green, blue, yellow]);
  await thumbnail(page, 2).click();
  await thumbnail(page, 3).click({ modifiers: ['Shift'] });
  await thumbnail(page, 2).click({ button: 'right' });
  await recordThumbnailAnimations(page);
  await page.getByRole('button', { name: 'Delete Pages', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete 2 pages?' });
  await expect(dialog).toContainText('Pages 2, 3 will be removed');
  await dialog.getByRole('button', { name: 'Delete 2 pages', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', 'thumbnail-2 thumbnail-3 ');
  await expect(pageCounter(page, 2)).toBeVisible();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, yellow);
});

test('Thumbnail toolbar confirms deletion with reduced motion enabled', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPdf(page);
  await thumbnail(page, 2).click();
  await recordThumbnailAnimations(page);
  await page.getByRole('button', { name: 'Page actions', exact: true }).click();
  await page.getByRole('group', { name: 'Page actions' }).getByRole('button', { name: 'Delete pages', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete page?' });
  await expect(dialog).toContainText('Page 2 will be removed');
  await dialog.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(pageCounter(page, 2)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-animated-thumbnails', '');
  await expectThumbnail(page, 2, blue);
});

async function saveEditableCopy(page: Page) {
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download editable copy', exact: true }).click(),
  ]);
  expect(await download.failure()).toBeNull();
  return readFile(await download.path());
}

async function hoverDropEdge(page: Page, source: number, target: number, edge: 'before' | 'after', fromImage = false) {
  const targetCard = thumbnail(page, target);
  const sourceCard = thumbnail(page, source);
  await sourceCard.scrollIntoViewIfNeeded();
  const originSurface = fromImage
    ? sourceCard.getByRole('img', { name: `Thumbnail for page ${source}` }) : sourceCard;
  await expect(originSurface).toBeVisible();
  const origin = await originSurface.boundingBox();
  if (!origin) throw new Error('Source thumbnail unavailable');
  const sourceX = origin.x + origin.width / 2;
  const sourceY = origin.y + origin.height / 2;
  await page.mouse.move(sourceX, sourceY);
  await page.mouse.down();
  await page.mouse.move(sourceX - 14, sourceY, { steps: 3 });
  // Focus on drag start can scroll the list. Measure the destination after it settles.
  await targetCard.scrollIntoViewIfNeeded();
  const destination = await targetCard.boundingBox();
  if (!destination) throw new Error('Destination thumbnail unavailable');
  const targetX = destination.x + destination.width / 2;
  const targetY = destination.y + destination.height * (edge === 'before' ? 0.4 : 0.6);
  await page.mouse.move(targetX, targetY);
  await page.mouse.move(targetX + 1, targetY);

  const marker = targetCard.getByTestId('drop-indicator-line');
  await expect(marker).toHaveAttribute('data-drop-position', edge);
  expect(await targetCard.boundingBox()).toEqual(destination);
  const markerBox = await marker.boundingBox();
  if (!markerBox) throw new Error('Drop marker unavailable');
  if (edge === 'before') expect(markerBox.y).toBeLessThan(targetY);
  else expect(markerBox.y).toBeGreaterThan(targetY);
}

test('a rendered thumbnail image starts a page move in Annotate mode', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('tab', { name: 'Annotate', exact: true }).click();
  await expectThumbnail(page, 1, red);
  // Force Virtua's real scrolling-state style on the virtual content. The
  // rendered card must still own the image hit area, as it does mid-scroll.
  const source = thumbnail(page, 1);
  const hitPage = await source.getByRole('img', { name: 'Thumbnail for page 1' }).evaluate(img => {
    const content = img.closest('[data-thumbnail-list]')?.firstElementChild?.firstElementChild;
    if (!(content instanceof HTMLElement)) throw new Error('Thumbnail virtual content is missing');
    content.style.pointerEvents = 'none';
    const bounds = img.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      ?.closest('[id^="thumbnail-"]')?.id;
  });
  expect(hitPage).toBe('thumbnail-1');
  await hoverDropEdge(page, 1, 2, 'after', true);
  await page.mouse.up();
  await expectThumbnail(page, 1, green);
  await expectThumbnail(page, 2, red);
});

test('thumbnail drop after matches the marker, survives reopen, and undoes in one step', async ({ page, browser }) => {
  await openPdf(page);
  await expectThumbnail(page, 2, green);
  await hoverDropEdge(page, 1, 2, 'after');
  await page.mouse.up();
  await expect(page.getByTestId('drop-indicator-line')).toHaveCount(0);
  await expectThumbnail(page, 1, green);
  await expectThumbnail(page, 2, red);
  await expectThumbnail(page, 3, blue);
  await expect(pageCounter(page, 3)).toHaveValue('2');

  const saved = await saveEditableCopy(page);
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await openBytes(reopened, saved, 'reordered.pdf');
    await expectThumbnail(reopened, 1, green);
    await expectThumbnail(reopened, 2, red);
    await expectThumbnail(reopened, 3, blue);
  } finally {
    await fresh.close();
  }

  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await page.getByTitle('Undo', { exact: true }).click();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, green);
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await page.getByTitle('Redo', { exact: true }).click();
  await expectThumbnail(page, 1, green);
  await expectThumbnail(page, 2, red);
});

test('moving the first annotated page keeps native notes attached and editable through Save and reopen', async ({ page, browser }) => {
  const { PDFDocument, PDFDict, PDFHexString, PDFName, PDFString } = await import('pdf-lib');
  const doc = await PDFDocument.load(await coloredPdf([red, green, blue]));
  const expected = ['First native note', 'Second native note'];
  for (const [index, preceding] of expected.entries()) {
    const sheet = doc.getPage(index);
    const note = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Text', P: sheet.ref, Rect: [40 + 30 * index, 340, 62 + 30 * index, 362],
      Contents: PDFString.of(preceding), NM: PDFString.of('reused-name-in-source'),
    }));
    sheet.node.set(PDFName.of('Annots'), doc.context.obj([note]));
  }
  await openBytes(page, Buffer.from(await doc.save()), 'annotated-first-page.pdf');
  await expectThumbnail(page, 1, red);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const editable = page.getByRole('button', { name: 'Download editable copy', exact: true });
  await expect(editable).toBeEnabled();
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await hoverDropEdge(page, 1, 2, 'after');
  await page.mouse.up();
  await expectThumbnail(page, 2, red);
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await expect(editable).toBeEnabled();
  await expect(page.getByText('Native annotation recovery incomplete', { exact: true })).toHaveCount(0);
  const bytes = await saveEditableCopy(page);
  const output = await PDFDocument.load(bytes);
  const readNotes = (p: number) => output.getPage(p).node.Annots()?.asArray().map(ref => {
    const note = output.context.lookup(ref, PDFDict);
    expect(String(note.get(PDFName.of('P')))).toBe(String(output.getPage(p).ref));
    return note.lookup(PDFName.of('Contents'), PDFString, PDFHexString).decodeText();
  });
  expect(readNotes(0)).toEqual([expected[1]]);
  expect(readNotes(1)).toEqual([expected[0]]);
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await openBytes(reopened, bytes, 'reordered-annotated.pdf');
    await expectThumbnail(reopened, 2, red);
    await reopened.getByRole('tab', { name: 'File', exact: true }).click();
    await expect(reopened.getByRole('button', { name: 'Download editable copy', exact: true })).toBeEnabled();
  } finally { await fresh.close(); }
});

test('reopening a PDF keeps its native artwork and permits reorder despite unverified recovery claims', async ({ page, context }) => {
  const { PDFDocument, PDFName } = await import('pdf-lib');
  const doc = await PDFDocument.load(await coloredPdf([red, green, blue]));
  const first = doc.getPage(0);
  const appearance = doc.context.register(doc.context.flateStream('1 1 1 rg 0 0 60 24 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 24],
  }));
  const ref = doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [30, 400, 90, 424], F: 4, AP: { N: appearance }, P: first.ref,
  }));
  first.node.set(PDFName.of('Annots'), doc.context.obj([ref]));
  const bytes = Buffer.from(await doc.save());
  await openBytes(page, bytes, 'recovery-reorder.pdf');
  const original = page.locator('[data-page="1"] [data-native-annotation-appearance]');
  await expect(original).toHaveCount(1);
  const originalArtwork = await original.getAttribute('src');

  // Seed a prior, unverifiable sidecar in this isolated browser context.
  // There are no actual edit commands in the journal and no live user edits.
  const sourceId = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('DocCraftAnnotations');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const read = () => new Promise((resolve, reject) => {
        const request = db.transaction('annotations').objectStore('annotations').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      type CachedRoot = { rect: { x: number }; data: { nativeSourceRef?: string; nativeEditProvenance?: object } };
      type Entry = { id: string; annotations: CachedRoot[] };
      let entry: Entry | undefined;
      for (let i = 0; !entry && i < 50; i += 1) {
        entry = (await read() as Entry[]).find(row => row.annotations.some(a => a.data.nativeSourceRef));
        if (!entry) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!entry) throw new Error('Source annotation was not hydrated');
      const root = entry.annotations.find(a => a.data.nativeSourceRef)!;
      root.rect.x += 80;
      root.data.nativeEditProvenance = {
        documentKey: entry.id, sourceRevision: entry.id, sourceRef: root.data.nativeSourceRef,
        commandId: 'unverified-snapshot', fields: ['rect'],
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('annotations', 'readwrite');
        tx.objectStore('annotations').put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return entry.id;
    } finally { db.close(); }
  });
  await page.close();
  const reopened = await context.newPage();
  await openBytes(reopened, bytes, 'recovery-reorder.pdf');
  await expect(reopened.getByText('Native annotation recovery incomplete', { exact: true })).toBeVisible();
  await expect(reopened.locator('[data-page="1"] [data-native-annotation-appearance]')).toHaveAttribute('src', originalArtwork!);
  await hoverDropEdge(reopened, 1, 2, 'after', true);
  await reopened.mouse.up();
  await expectThumbnail(reopened, 1, green);
  await expectThumbnail(reopened, 2, red);
  await expect(reopened.getByText('Page move blocked', { exact: true })).toHaveCount(0);

  const output = await PDFDocument.load(await saveEditableCopy(reopened));
  expect(output.getPageCount()).toBe(3);
  expect(String(output.getPage(1).ref)).toBe(String(first.ref));
  const oldRecord = await reopened.evaluate(async id => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('DocCraftAnnotations');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const r = db.transaction('annotations').objectStore('annotations').get(id);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally { db.close(); }
  }, sourceId);
  expect(oldRecord).toMatchObject({ annotations: expect.arrayContaining([
    expect.objectContaining({ data: expect.objectContaining({
      nativeEditProvenance: expect.objectContaining({ commandId: 'unverified-snapshot' }),
    }) }),
  ]) });
});

test('thumbnail drop before moves a later page upward without shifting the hit area', async ({ page }) => {
  await openPdf(page);
  await expectThumbnail(page, 3, blue);
  await hoverDropEdge(page, 3, 1, 'before');
  await page.mouse.up();
  await expectThumbnail(page, 1, blue);
  await expectThumbnail(page, 2, red);
  await expectThumbnail(page, 3, green);
});

test('thumbnail block drop after the last page keeps noncontiguous pages in document order', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await openPdf(page, [red, green, blue, magenta, yellow]);
  await assertCompactPages(page);
  await thumbnail(page, 3).click();
  await thumbnail(page, 1).click({ modifiers: ['Control'] });

  // Advance the viewer independently before dragging so the selection check
  // does not depend on when Chromium settles its continuous-page layout.
  const current = pageCounter(page, 5);
  await current.fill('4');
  await current.press('Enter');
  await expect(current).toHaveValue('4');
  await expect(page.locator('[id^="thumbnail-"][aria-pressed="true"]')).toHaveCount(2);
  await expect(thumbnail(page, 4)).toHaveAttribute('aria-current', 'page');
  for (const selected of [1, 3]) {
    await expect(thumbnail(page, selected)).toHaveAttribute('aria-pressed', 'true');
  }
  await hoverDropEdge(page, 1, 5, 'after');
  await page.mouse.up();
  for (const [index, color] of [green, magenta, yellow, red, blue].entries()) {
    await expectThumbnail(page, index + 1, color);
  }
  await expect(thumbnail(page, 4)).toHaveAttribute('aria-pressed', 'true');
  await expect(thumbnail(page, 5)).toHaveAttribute('aria-pressed', 'true');
  await expect(pageCounter(page, 5)).toHaveValue('4');
});

test('viewer navigation preserves the thumbnail selection and saved block order', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  const source = await coloredPdf([red, green, blue, magenta, yellow]);
  await openBytes(page, source, 'five-pages.pdf');
  await expectThumbnail(page, 1, red);
  await assertCompactPages(page);
  await thumbnail(page, 3).click();
  await thumbnail(page, 1).click({ modifiers: ['Control'] });
  const current = pageCounter(page, 5);
  await current.fill('4');
  await current.press('Enter');
  await expect(current).toHaveValue('4');
  await expect(thumbnail(page, 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(thumbnail(page, 3)).toHaveAttribute('aria-pressed', 'true');
  await expect(thumbnail(page, 4)).toHaveAttribute('aria-current', 'page');
  await expect(thumbnail(page, 4)).toHaveAttribute('aria-pressed', 'false');

  await hoverDropEdge(page, 1, 5, 'after');
  await page.mouse.up();
  const expectedColors = [green, magenta, yellow, red, blue];
  for (const [index, color] of expectedColors.entries()) {
    await expectThumbnail(page, index + 1, color);
  }
  const output = await saveEditableCopy(page);
  const { PDFDocument } = await import('pdf-lib');
  const originalPages = (await PDFDocument.load(source)).getPages().map(item => String(item.ref));
  const savedPages = (await PDFDocument.load(output)).getPages().map(item => String(item.ref));
  expect(savedPages).toEqual([1, 3, 4, 0, 2].map(index => originalPages[index]));

  const fresh = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  try {
    const reopened = await fresh.newPage();
    await openBytes(reopened, output, 'reopened-reorder.pdf');
    await assertCompactPages(reopened);
    for (const [index, color] of expectedColors.entries()) {
      await expectThumbnail(reopened, index + 1, color);
    }
  } finally {
    await fresh.close();
  }
});

test('thumbnail no-op, selected anchor and cancelled drops leave history unchanged', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await hoverDropEdge(page, 1, 2, 'before');
  await page.mouse.up();
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();

  await hoverDropEdge(page, 1, 2, 'after');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.getByTestId('drop-indicator-line')).toHaveCount(0);
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();

  await thumbnail(page, 1).click();
  await thumbnail(page, 2).click({ modifiers: ['Control'] });
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await thumbnail(page, 1).dispatchEvent('dragstart', { dataTransfer });
  await thumbnail(page, 2).dispatchEvent('dragover', { dataTransfer });
  await expect(page.getByTestId('drop-indicator-line')).toHaveCount(0);
  await thumbnail(page, 2).dispatchEvent('drop', { dataTransfer });
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await expectThumbnail(page, 1, red);
  await expectThumbnail(page, 2, green);
});

test('thumbnail reorder still targets the final page after the source row is virtualized away', async ({ page }) => {
  const { PDFDocument } = await import('pdf-lib');
  const source = await PDFDocument.create();
  const widths = Array.from({ length: 40 }, (_, i) => 300 + i);
  for (const width of widths) source.addPage([width, 480]);
  await openBytes(page, Buffer.from(await source.save()), 'virtualized.pdf');

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await thumbnail(page, 1).dispatchEvent('dragstart', { dataTransfer });
  const counter = pageCounter(page, 40);
  await counter.fill('40');
  await counter.press('Enter');
  await expect(thumbnail(page, 1)).toHaveCount(0);
  const target = thumbnail(page, 40);
  await target.scrollIntoViewIfNeeded();
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('End thumbnail unavailable');
  const input = { dataTransfer, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height * 0.6 };
  await target.dispatchEvent('dragover', input);
  await expect(target.getByTestId('drop-indicator-line')).toHaveAttribute('data-drop-position', 'after');
  await target.dispatchEvent('drop', input);
  await expect(target.getByTestId('page-dimension-badge')).toHaveText('300 × 480 pt');

  const saved = await PDFDocument.load(await saveEditableCopy(page));
  expect(saved.getPages().map((sheet) => sheet.getWidth())).toEqual([...widths.slice(1), widths[0]]);
});

test('a different PDF revision invalidates a drag before it can reorder', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await thumbnail(page, 1).dispatchEvent('dragstart', { dataTransfer });
  await thumbnail(page, 2).click();
  await page.getByRole('button', { name: 'Rotate selected or current pages', exact: true }).click();
  await expect(thumbnail(page, 2).getByTestId('page-rotation-badge')).toHaveText('90°');

  const target = thumbnail(page, 2);
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('Target thumbnail unavailable');
  const input = { dataTransfer, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height * 0.6 };
  await target.dispatchEvent('dragover', input);
  await expect(target.getByTestId('drop-indicator-line')).toHaveCount(0);
  await target.dispatchEvent('drop', input);
  await expect(page.getByText('Reorder Cancelled', { exact: true })).toBeVisible();
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(target.getByTestId('page-rotation-badge')).toHaveCount(0);
  await expect(page.getByTitle('Undo', { exact: true })).toBeDisabled();
  await expectThumbnail(page, 1, red);
});

async function dropPdfFiles(page: Page, on: number, files: { name: string; bytes: Buffer }[]) {
  const dataTransfer = await page.evaluateHandle((entries) => {
    const transfer = new DataTransfer();
    for (const { name, bytes } of entries) {
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
    }
    return transfer;
  }, files.map(({ name, bytes }) => ({ name, bytes: [...bytes] })));
  try {
    const target = thumbnail(page, on);
    const box = (await target.boundingBox())!;
    const clientY = box.y + box.height * 0.75;
    await target.dispatchEvent('dragover', { dataTransfer, clientY });
    await target.dispatchEvent('drop', { dataTransfer, clientY });
  } finally {
    await dataTransfer.dispose();
  }
}

test('dropping two PDFs on a thumbnail inserts both in order as one undoable edit', async ({ page }) => {
  await openPdf(page);
  await expectThumbnail(page, 2, green);
  await dropPdfFiles(page, 2, [
    { name: 'first.pdf', bytes: await coloredPdf([magenta, yellow]) },
    { name: 'second.pdf', bytes: await coloredPdf([red]) },
  ]);
  await expect(pageCounter(page, 6)).toBeVisible();
  await expect(page.getByText('Batch PDFs Inserted', { exact: true })).toBeVisible();
  await expectThumbnail(page, 2, green);
  await expectThumbnail(page, 3, magenta);
  await expectThumbnail(page, 4, yellow);
  const counter = pageCounter(page, 6);
  await counter.fill('6');
  await counter.press('Enter');
  await expectThumbnail(page, 5, red);
  await expectThumbnail(page, 6, blue);

  await page.getByRole('button', { name: /^Undo\b/ }).first().click();
  await expect(pageCounter(page, 3)).toBeVisible();
  await expectThumbnail(page, 3, blue);
});

test('a malformed second dropped PDF does not insert the first PDF', async ({ page }) => {
  await openPdf(page);
  await expectThumbnail(page, 2, green);
  await dropPdfFiles(page, 2, [
    { name: 'valid.pdf', bytes: await coloredPdf([magenta]) },
    { name: 'invalid.pdf', bytes: Buffer.from('not a PDF') },
  ]);
  await expect(page.getByText('Insert PDF Failed', { exact: true })).toBeVisible();
  await expect(pageCounter(page, 3)).toBeVisible();
  await expectThumbnail(page, 3, blue);
});

test('compact Pages pane keeps thumbnails close to its single header at desktop widths', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await openPdf(page);
  const sidebar = page.getByTestId('sidebar-panel');
  const header = sidebar.getByTestId('pages-pane-header');
  await expect(sidebar.getByRole('heading', { name: 'Pages 3' })).toHaveCount(1);
  const first = thumbnail(page, 1);
  const headerBox = await header.boundingBox();
  const thumbBox = await first.boundingBox();
  expect(headerBox?.height).toBeLessThanOrEqual(42);
  expect((thumbBox?.y ?? 500) - (headerBox?.y ?? 0)).toBeLessThanOrEqual(50);
  expect((headerBox?.width ?? 500)).toBeLessThan(205);

  const display = header.getByRole('button', { name: 'Thumbnail display and filters' });
  await display.click();
  await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Large', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(display).toBeFocused();
  await expect(display).toHaveAttribute('aria-expanded', 'false');

  const actions = header.getByRole('button', { name: 'Page actions' });
  await actions.click();
  const menu = page.getByRole('group', { name: 'Page actions' });
  await expect(menu.getByRole('button', { name: 'Rotate pages', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Page labels', exact: true })).toBeAttached();
  await header.getByRole('button', { name: 'Collapse left pane' }).click();
  await expect(header).toBeHidden();
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await expect(header).toBeVisible();
});

test.describe('compact Pages pane on a narrow touch screen', () => {
  test.use({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });

  test('fits inside the mobile drawer and opens the same page actions', async ({ page }) => {
    await stubNativeFilePickers(page);
    await page.goto('./');
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Browse Files' }).tap(),
    ]);
    await chooser.setFiles({ name: 'three pages.pdf', mimeType: 'application/pdf', buffer: await coloredPdf([red, green, blue]) });
    await page.getByTestId('mobile-hamburger').tap();
    const header = page.getByTestId('pages-pane-header');
    await expect(header).toBeVisible();
    await expect(header.getByRole('heading', { name: 'Pages 3' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Collapse left pane' })).toHaveCount(0);
    await expectThumbnail(page, 1, red);
    await header.getByRole('button', { name: 'Page actions' }).tap();
    const group = page.getByRole('group', { name: 'Page actions' });
    await expect(group.getByRole('button', { name: 'Extract pages' })).toBeInViewport();
    await group.getByRole('button', { name: 'Extract pages' }).tap();
    await expect(page.getByRole('dialog', { name: /extract/i })).toBeVisible();
    await expect(group).toHaveCount(0);
  });
});

for (const width of [1024, 1440]) {
  test(`Page action labels stay readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 620 });
    await openPdf(page);
    const trigger = page.getByRole('button', { name: 'Page actions' });
    await trigger.click();
    const group = page.getByRole('group', { name: 'Page actions' });
    const rows = group.getByRole('button');
    await expect(rows).toHaveCount(11);
    await expect.poll(() => rows.evaluateAll((buttons) => {
      const menu = buttons[0].closest('[role=group]')!;
      const first = buttons[0].getBoundingClientRect();
      return {
        fullWidth: first.width >= menu.clientWidth - 22,
        readable: buttons.every(button => {
          const row = button.getBoundingClientRect();
          const label = button.querySelector('span')!;
          const text = label.getBoundingClientRect();
          return text.width >= 58 && text.top >= row.top - 1 && text.bottom <= row.bottom + 1;
        }),
        separate: buttons.every((button, index) => index === 0 ||
          button.getBoundingClientRect().top >= buttons[index - 1].getBoundingClientRect().bottom - 1),
        withinMenu: menu.scrollWidth <= menu.clientWidth,
      };
    })).toEqual({ fullWidth: true, readable: true, separate: true, withinMenu: true });
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.focus();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(group).toHaveCount(0);
  });
}
