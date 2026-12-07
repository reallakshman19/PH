import { expect, test, type Locator, type Page } from '@playwright/test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 900 }, trace: 'off', screenshot: 'off', video: 'off' });

async function source(withLeader = false, unsupportedMarkup = false) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  // Editable foreign FreeText contains both its original vector graphics
  // and text operators. A form containing graphics *only* cannot safely
  // undergo rich-text substitution: the writer rightly rejects it.
  const font = pdf.context.register(pdf.context.obj({
    Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica',
  }));
  const appearance = pdf.context.register(pdf.context.flateStream(
    withLeader
      ? 'q 1 0 0 RG 10 10 m 65 45 l 100 45 l S 16 15 m 10 10 l 18 11 l S Q q 0 0.7 0 rg 100 25 120 40 re f BT /F1 9 Tf 104 40 Td (Imported rich callout) Tj ET Q'
      : 'q 0 0.7 0 rg 0 0 150 40 re f Q q BT /F1 9 Tf 4 4 Td (Imported rich callout) Tj ET Q',
    { Type: 'XObject', Subtype: 'Form', BBox: withLeader ? [0, 0, 220, 70] : [0, 0, 150, 40],
      Resources: { Font: { F1: font } } },
  ));
  const callout = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'FreeText', IT: 'FreeTextCallout',
    NM: PDFString.of('imported-rich-callout'), P: sheet.ref,
    Rect: withLeader ? [120, 450, 340, 520] : [60, 520, 210, 560],
    RD: withLeader ? [100, 5, 0, 25] : [30, 0, 0, 0],
    CL: withLeader ? [130, 460, 185, 495, 220, 495] : [60, 540, 90, 540],
    ...(withLeader ? { LE: 'OpenArrow' } : {}),
    Contents: PDFString.of('Imported rich callout'),
    RC: PDFString.of(unsupportedMarkup
      ? '<body><p><strong>Imported rich callout</strong></p></body>'
      : '<body><p>Imported rich callout</p></body>'),
    DA: PDFString.of('/Helv 14 Tf 0 g'), AP: { N: appearance },
  }));
  const line = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Line', NM: PDFString.of('imported-line'),
    P: sheet.ref, Rect: [240, 450, 390, 490],
    L: [240, 470, 390, 470], AP: { N: appearance },
  }));
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj(withLeader ? [callout] : [callout, line]));
  return new Uint8Array(await pdf.save());
}

async function open(page: Page, bytes: Uint8Array) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await picker.setFiles({ name: 'synthetic-native-AP.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 30_000 });
}

async function save(page: Page) {
  await page.getByRole('tab', { name: 'File' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const stream = await download.createReadStream();
  if (!stream) throw new Error('Missing PDF download stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  await download.delete();
  return new Uint8Array(Buffer.concat(chunks));
}

async function center(element: Locator) {
  await expect(element).toBeVisible();
  const box = await element.boundingBox();
  if (!box) throw new Error('Missing callout handle bounds');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function recoveredCallout(page: Page) {
  return page.evaluate(async () => {
    type SavedCallout = { id: string; data?: { text?: string; knee?: { x: number; y: number } } };
    const request = indexedDB.open('DocCraftAnnotations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const query = db.transaction('annotations', 'readonly').objectStore('annotations').getAll();
    const rows = await new Promise<Array<{ annotations?: SavedCallout[] }>>((resolve, reject) => {
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
    db.close();
    return rows.flatMap((row) => row.annotations ?? []).find((item) => item.id === 'imported-rich-callout')?.data;
  });
}

test('downloads a separate warned copy and keeps an unsupported native text edit pending', async ({ page }) => {
  const original = await source(true, true);
  await open(page, original);
  const callout = page.locator('[data-native-annotation-id="imported-rich-callout"]');
  await callout.locator('[data-native-annotation-hit-target]').click();
  await page.getByRole('button', { name: 'Edit text (retain styles)' }).click();
  const text = page.getByRole('textbox', { name: 'Text', exact: true });
  await expect(text).toBeVisible();
  await text.fill('Pending rich edit');
  await expect.poll(async () => (await recoveredCallout(page))?.text).toBe('Pending rich edit');
  await page.getByRole('tab', { name: 'Annotate', exact: true }).click();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const surface = page.locator('[data-page="1"]').first();
  await surface.click({ position: { x: 330, y: 110 } });
  await expect(surface.getByText('New note', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('synthetic-native-AP-editable-with-warnings.pdf');
  const toast = page.getByRole('alert').filter({ hasText: 'Saved with warning' });
  await expect(toast).toContainText('Page 1, callout (imported-rich-callout)');
  await expect(toast).toContainText('pending edit remains open');
  const stream = await download.createReadStream();
  expect(stream).toBeTruthy();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const saved = await PDFDocument.load(Buffer.concat(chunks));
  const annotations = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const dicts = Array.from({ length: annotations.size() }, (_, i) => annotations.lookup(i, PDFDict));
  const rich = dicts.find(dict => dict.lookupMaybe(PDFName.of('NM'), PDFString)?.decodeText() === 'imported-rich-callout')!;
  expect(rich.lookup(PDFName.of('RC'), PDFString).decodeText()).toBe('<body><p><strong>Imported rich callout</strong></p></body>');
  expect(rich.lookup(PDFName.of('Contents'), PDFString).decodeText()).toBe('Imported rich callout');
  expect(dicts.some(dict => dict.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText() === 'New note')).toBe(true);
  expect((await recoveredCallout(page))?.text).toBe('Pending rich edit');
});

async function restoreUnsavedAnnotations(page: Page) {
  const choice = page.getByRole('dialog', { name: 'Restore unsaved annotations?' });
  await expect(choice).toBeVisible();
  await choice.getByRole('button', { name: 'Restore annotations', exact: true }).click();
  await expect(choice).toHaveCount(0);
}

test('drags the imported arrow and elbow independently and saves their non-orthogonal coordinates', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const bytes = await source(true);
  await open(page, bytes);
  const selector = '[data-native-annotation-id="imported-rich-callout"]';
  const callout = page.locator(selector);
  await expect(callout.locator('img[data-native-annotation-appearance]')).toBeVisible();
  const body = callout.locator('[data-native-annotation-hit-target]');
  await body.click();

  const arrow = callout.getByTestId('callout-anchor-handle');
  const elbow = callout.getByTestId('callout-knee-handle');
  const arrowStart = await center(arrow);
  const elbowStart = await center(elbow);
  const bodyStart = await body.boundingBox();
  if (!bodyStart) throw new Error('Missing callout body');
  const scale = bodyStart.width / 120;

  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx * scale, from.y + dy * scale, { steps: 5 });
    await page.mouse.up();
  };
  await drag(arrowStart, -25, 13);
  const arrowMoved = await center(arrow);
  expect(arrowMoved.x).toBeCloseTo(arrowStart.x - 25 * scale, 0);
  const elbowAfterArrow = await center(elbow);
  expect(elbowAfterArrow.x).toBeCloseTo(elbowStart.x, 0);
  expect(elbowAfterArrow.y).toBeCloseTo(elbowStart.y, 0);

  await drag(elbowAfterArrow, 9, -6);
  const elbowMoved = await center(elbow);
  expect(elbowMoved.x).toBeCloseTo(elbowStart.x + 9 * scale, 0);
  expect(elbowMoved.y).toBeCloseTo(elbowStart.y - 6 * scale, 0);
  const arrowAfterElbow = await center(arrow);
  expect(arrowAfterElbow.x).toBeCloseTo(arrowMoved.x, 0);
  expect(arrowAfterElbow.y).toBeCloseTo(arrowMoved.y, 0);

  await expect.poll(async () => (await recoveredCallout(page))?.knee?.x ?? 0, { timeout: 15_000 }).toBeCloseTo(194, 0);
  await open(page, bytes);
  await restoreUnsavedAnnotations(page);
  await expect(callout.locator('img[data-native-annotation-appearance]')).toHaveCount(0);
  const output = await save(page);
  const saved = await PDFDocument.load(output);
  const annotation = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const cl = annotation.lookup(PDFName.of('CL'), PDFArray);
  [105, 447, 194, 501, 220, 495].forEach((point, index) => expect(cl.lookup(index, PDFNumber).asNumber()).toBeCloseTo(point, 0));
  expect(annotation.lookup(PDFName.of('RC'), PDFString).decodeText()).toBe('<body><p>Imported rich callout</p></body>');

  const context = await browser.newContext();
  try {
    const reopened = await context.newPage();
    await open(reopened, output);
    const nativeCallout = reopened.locator(selector);
    await expect(nativeCallout.locator('img[data-native-annotation-appearance]')).toBeVisible();
    await nativeCallout.locator('[data-native-annotation-hit-target]').click();
    await expect(nativeCallout.getByTestId('callout-anchor-handle')).toBeVisible();
    await expect(nativeCallout.getByTestId('callout-knee-handle')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('resizes an imported rich callout in the workspace and saves its original text and leader', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await open(page, await source(true));
  const selector = '[data-native-annotation-id="imported-rich-callout"]';
  const callout = page.locator(selector);
  await expect(callout.locator('img[data-native-annotation-appearance]')).toBeVisible();
  const body = callout.locator('[data-native-annotation-hit-target]');
  await body.click();

  const box = await body.boundingBox();
  if (!box) throw new Error('Missing callout body bounds');
  const scale = box.width / 120;
  const handle = await center(callout.locator('.cursor-se-resize'));
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x + 25 * scale, handle.y + 20 * scale, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await body.boundingBox())?.width ?? 0).toBeCloseTo(145 * scale, 0);

  const output = await save(page);
  const saved = await PDFDocument.load(output);
  const annotation = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const cl = annotation.lookup(PDFName.of('CL'), PDFArray);
  [130, 460, 185, 495, 220, 485].forEach((point, index) => expect(cl.lookup(index, PDFNumber).asNumber()).toBeCloseTo(point, 0));
  expect(annotation.lookup(PDFName.of('RC'), PDFString).decodeText()).toBe('<body><p>Imported rich callout</p></body>');
  expect(annotation.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'))).toBeDefined();

  const context = await browser.newContext();
  try {
    const reopened = await context.newPage();
    await open(reopened, output);
    const nativeCallout = reopened.locator(selector);
    await expect(nativeCallout.locator('img[data-native-annotation-appearance]')).toBeVisible();
    const reopenedBody = nativeCallout.locator('[data-native-annotation-hit-target]');
    await reopenedBody.click();
    await expect(nativeCallout.getByTestId('callout-anchor-handle')).toBeVisible();
    await expect.poll(async () => (await reopenedBody.boundingBox())?.width ?? 0).toBeCloseTo(145 * scale, 0);
  } finally {
    await context.close();
  }
});

test('source AP callout and line stay visible, selectable and native after save/reopen', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await open(page, await source());

  const callout = page.locator('[data-page="1"] [data-native-annotation-id="imported-rich-callout"]');
  const line = page.locator('[data-page="1"] [data-native-annotation-id="imported-line"]');
  await expect(callout.locator('img[data-native-annotation-appearance]')).toBeVisible({ timeout: 25_000 });
  await expect(line.locator('img[data-native-annotation-appearance]')).toBeVisible();

  const image = callout.locator('img[data-native-annotation-appearance]');
  // The fixture's own /AP paints a solid green rectangle; this must be the
  // actual native stream, not a generic HTML FreeText preview.
  const pixel = await image.evaluate((element: HTMLImageElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context || !canvas.width || !canvas.height) throw new Error('Empty source AP');
    context.drawImage(element, 0, 0);
    return Array.from(context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data);
  });
  expect(pixel[0]).toBeLessThan(60);
  expect(pixel[1]).toBeGreaterThan(120);
  expect(pixel[2]).toBeLessThan(60);
  expect(pixel[3]).toBeGreaterThan(200);

  const body = callout.locator('[data-native-annotation-hit-target]');
  const bounds = await Promise.all([image.boundingBox(), body.boundingBox()]);
  if (!bounds[0] || !bounds[1]) throw new Error('Missing imported appearance or editor bounds');
  expect(bounds[0].width).toBeGreaterThan(bounds[1].width);
  expect(bounds[0].x).toBeLessThan(bounds[1].x);

  await body.click();
  await expect(page.getByText('Native rich text', { exact: true })).toBeVisible();
  await line.locator('[data-native-annotation-hit-target]').click();
  await expect(line.locator('.cursor-se-resize')).toBeVisible();

  const output = await save(page);
  const saved = await PDFDocument.load(output);
  const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const roots = Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict));
  expect(roots.some((dict) => dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'FreeText'
    && dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.get(PDFName.of('N')))).toBe(true);
  expect(roots.some((dict) => dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Line'
    && dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.get(PDFName.of('N')))).toBe(true);

  const context = await browser.newContext();
  try {
    const reopened = await context.newPage();
    await open(reopened, output);
    const reopenedCallout = reopened.locator('[data-native-annotation-id="imported-rich-callout"]');
    await expect(reopenedCallout.locator('img[data-native-annotation-appearance]')).toBeVisible();
    await reopenedCallout.locator('[data-native-annotation-hit-target]').click();
    await expect(reopened.getByText('Native rich text', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('editing imported rich FreeText survives refresh, drops stale preview and stays native on Save', async ({ page }) => {
  test.setTimeout(100_000);
  const bytes = await source();
  await open(page, bytes);
  const callout = page.locator('[data-native-annotation-id="imported-rich-callout"]');
  const body = callout.locator('[data-native-annotation-hit-target]');
  await expect(callout.locator('img[data-native-annotation-appearance]')).toBeVisible();

  await body.dblclick();
  const editor = body.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.fill('Updated native callout');
  await editor.press('Control+Enter');

  await expect(callout.locator('img[data-native-annotation-appearance]')).toHaveCount(0);
  // Wait for the actual asynchronous IndexedDB commit. Sleeping and hoping
  // the 400ms debounce completed would make refresh recovery a flaky test.
  await expect.poll(async () => (await recoveredCallout(page))?.text, { timeout: 15_000 }).toBe('Updated native callout');

  // Reopen the *same source bytes*. Hydration must respect the user's
  // revision-bound edit provenance rather than replacing text from /Contents.
  await open(page, bytes);
  await restoreUnsavedAnnotations(page);
  const recovered = page.locator('[data-native-annotation-id="imported-rich-callout"]');
  await expect(recovered.locator('img[data-native-annotation-appearance]')).toHaveCount(0);
  const recoveredBody = recovered.locator('[data-native-annotation-hit-target]');
  await recoveredBody.dblclick();
  await expect(recoveredBody.locator('textarea')).toHaveValue('Updated native callout');
  await recoveredBody.locator('textarea').press('Control+Enter');

  const saved = await PDFDocument.load(await save(page));
  const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const calloutDict = Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict))
    .find((dict) => dict.get(PDFName.of('Subtype'))?.toString() === '/FreeText')!;
  expect(calloutDict.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText()).toBe('Updated native callout');
  expect(calloutDict.get(PDFName.of('RC'))).toBeDefined();
  expect(calloutDict.lookupMaybe(PDFName.of('AP'), PDFDict)?.get(PDFName.of('N'))).toBeDefined();
  // Re-entering the editor after refresh must not silently auto-size a
  // source-native rich text body or rebase its appearance/leader geometry.
  const sourcePdf = await PDFDocument.load(bytes);
  const sourceAnnot = sourcePdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray)
    .lookup(0, PDFDict);
  for (const field of ['Rect', 'RD', 'CL', 'DA', 'IT']) {
    expect(calloutDict.get(PDFName.of(field))?.toString(),
      `Native ${field} was changed by a text-only edit`)
      .toBe(sourceAnnot.get(PDFName.of(field))?.toString());
  }
});

test('native deletion survives a new admission of the original PDF only with a durable issued command', async ({ page }) => {
  test.setTimeout(110_000);
  const bytes = await source();
  await open(page, bytes);
  const line = page.locator('[data-native-annotation-id="imported-line"]');
  await expect(line.locator('[data-native-annotation-hit-target]')).toBeVisible();
  await line.locator('[data-native-annotation-hit-target]').click();
  await page.keyboard.press('Delete');
  await expect(line).toHaveCount(0);

  // Verify the independent transaction journal contains the user-issued
  // deletion, not merely a plausible tombstone inside the mutable sidecar.
  await expect.poll(async () => page.evaluate(async () => {
    const openReq = indexedDB.open('pdf-hub-history-journal-browser-history-journal-v1');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      openReq.onsuccess = () => resolve(openReq.result);
      openReq.onerror = () => reject(openReq.error);
    });
    const tx = db.transaction('manifests', 'readonly');
    const req = tx.objectStore('manifests').getAll();
    const rows = await new Promise<Array<{
      entries?: Array<{ nativeMutations?: Array<{ kind: string; sourceName: string }> }>;
    }>>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.some((row) => row.entries?.some((entry) =>
      entry.nativeMutations?.some((mutation) =>
        mutation.kind === 'DELETE' && mutation.sourceName === 'imported-line')));
  }), { timeout: 20_000 }).toBe(true);

  await expect.poll(async () => page.evaluate(async () => {
    const request = indexedDB.open('DocCraftAnnotations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('annotations', 'readonly');
    const req = tx.objectStore('annotations').getAll();
    const rows = await new Promise<Array<{ nativeDeletionTombstones?: Array<{ sourceName: string }> }>>(
      (resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    db.close();
    return rows.some((row) => row.nativeDeletionTombstones?.some((item) =>
      item.sourceName === 'imported-line'));
  }), { timeout: 20_000 }).toBe(true);

  // A new Open creates a fresh journal, so the event must be recovered from
  // the preceding durable journal, not the new in-memory Undo stack.
  await open(page, bytes);
  await restoreUnsavedAnnotations(page);
  await expect(page.locator('[data-native-annotation-id="imported-line"]')).toHaveCount(0);
  const output = await PDFDocument.load(await save(page));
  const annots = output.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const names = Array.from({ length: annots.size() }, (_, i) =>
    annots.lookup(i, PDFDict).lookupMaybe(PDFName.of('NM'), PDFString, PDFHexString)?.decodeText());
  expect(names).toContain('imported-rich-callout');
  expect(names).not.toContain('imported-line');
});

test('forged cached native geometry cannot gain Save authority by fabricating provenance', async ({ page }) => {
  test.setTimeout(90_000);
  const bytes = await source();
  await open(page, bytes);
  await expect(page.locator('[data-native-annotation-id="imported-line"]')).toBeVisible();

  await expect.poll(async () => page.evaluate(async () => {
    const request = indexedDB.open('DocCraftAnnotations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('annotations', 'readonly');
    const req = tx.objectStore('annotations').getAll();
    const rows = await new Promise<Array<{
      annotations?: Array<{ id: string; data?: { geometryVersion?: number } }>;
    }>>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.some((row) => row.annotations?.some((item) =>
      item.id === 'imported-line' && item.data?.geometryVersion === 2));
  }), { timeout: 15_000 }).toBe(true);

  // Change only the recovery sidecar. No annotation command or durable history
  // entry was issued by the application.
  const forgedCount = await page.evaluate(async () => {
    const request = indexedDB.open('DocCraftAnnotations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('annotations', 'readwrite');
    const store = tx.objectStore('annotations');
    const req = store.getAll();
    const rows = await new Promise<Array<{
      id: string;
      annotations: Array<{
        id: string;
        rect: { x: number; y: number; width: number; height: number };
        data: { nativeSourceRef?: string; nativeEditProvenance?: unknown };
      }>;
    }>>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    let forged = 0;
    for (const row of rows) {
      const target = row.annotations.find((item) => item.id === 'imported-line');
      if (!target?.data.nativeSourceRef) continue;
      target.rect.x += 90;
      target.data.nativeEditProvenance = {
        sourceRevision: row.id, sourceRef: target.data.nativeSourceRef,
        commandId: 'plausible-but-never-issued',
        fields: ['rect'],
      };
      store.put(row);
      forged += 1;
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return forged;
  });
  expect(forgedCount).toBe(1);

  await open(page, bytes);
  await expect(page.getByText('Native annotation recovery incomplete')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'File' }).click();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeEnabled();
  const [copy] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(copy.suggestedFilename()).toContain('editable-with-warnings.pdf');
  const stream = await copy.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));
});
test('selects imported FreeText at the painted ends after a 90° or 270° turn and after PDF reopen', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612,792]);
  const form = pdf.context.register(pdf.context.flateStream('q 0 .6 .2 rg 0 0 144 40 re f Q', {
    Type:'XObject', Subtype:'Form', BBox:[0,0,144,40], Resources:{},
  }));
  const annot = pdf.context.register(pdf.context.obj({
    Type:'Annot', Subtype:'FreeText', NM:PDFString.of('rotation-box'), P:sheet.ref,
    Rect:[150,460,294,500], Contents:PDFString.of('Turned native textbox'), DA:PDFString.of('/Helv 10 Tf 0 g'), AP:{N:form},
  }));
  sheet.node.set(PDFName.of('Annots'),pdf.context.obj([annot]));
  await open(page,await pdf.save());
  const root = (current:Page) => current.locator('[data-native-annotation-id="rotation-box"]');
  const hit = (current:Page) => root(current).locator('[data-native-annotation-hit-target]');
  const image = (current:Page) => root(current).locator('[data-native-annotation-appearance]');
  const assertPaintedHit = async (current:Page) => {
    await expect(image(current)).toBeVisible();
    const painted = await image(current).boundingBox();
    const target = await hit(current).boundingBox();
    expect(painted).not.toBeNull();
    expect(target).not.toBeNull();
    expect(painted!.height).toBeGreaterThan(painted!.width * 3);
    for (const axis of ['x','y','width','height'] as const) expect(target![axis]).toBeCloseTo(painted![axis],0);
    const edge = { x:painted!.x+painted!.width/2, y:painted!.y+painted!.height*.18 };
    expect(await current.evaluate(({x,y})=>Boolean(document.elementFromPoint(x,y)?.closest('[data-native-annotation-hit-target]')), edge)).toBe(true);
    await current.mouse.click(edge.x,edge.y);
    await expect(root(current)).toHaveAttribute('data-native-selected','true');
    await current.mouse.dblclick(edge.x,edge.y);
    const inline = current.getByTestId('inline-text-editor-container');
    await expect(inline).toBeVisible();
    const editBounds = await inline.boundingBox();
    expect(editBounds!.height).toBeGreaterThan(editBounds!.width * 3);
    await current.keyboard.press('Escape');
    await expect(inline).toHaveCount(0);
  };
  await hit(page).click();
  const rotate = page.getByRole('combobox',{name:'Rotation',exact:true});
  await rotate.selectOption('90');
  await assertPaintedHit(page);
  await rotate.selectOption('270');
  await assertPaintedHit(page);
  const output = await save(page);
  const saved = await PDFDocument.load(output);
  const native = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const savedRect = native.lookup(PDFName.of('Rect'), PDFArray);
  expect([0,1,2,3].map(i=>savedRect.lookup(i,PDFNumber).asNumber())).toEqual([202,408,242,552]);
  expect(native.lookup(PDFName.of('Contents'), PDFString).decodeText()).toBe('Turned native textbox');
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await open(reopened,output);
    await assertPaintedHit(reopened);
    // /AP pixels already carry the exported turn on a fresh open; no CSS delta.
    expect(await image(reopened).evaluate(el=>el.style.transform)).toBe('rotate(0deg)');
  } finally { await fresh.close(); }
});
