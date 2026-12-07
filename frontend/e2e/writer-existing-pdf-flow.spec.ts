import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import type { WriterElementV2 } from '../src/core/writer-v2/types';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const markers = Array.from({ length: 246 }, (_, i) => `AF${String(i + 1).padStart(3, '0')}`);
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const pageOverlay = (page: Page, index: number) => page.locator(`[data-writer-overlay-v2][data-page-number="${index}"]`);

async function setup(page: Page) {
  await page.setViewportSize({ width: 1500, height: 1030 });
  await stubNativeFilePickers(page);
  await page.goto('./');
}
async function openPdf(page: Page, bytes: Uint8Array, first = false) {
  const picker = page.waitForEvent('filechooser');
  await btn(page, first ? 'Browse Files' : 'Open PDF').click();
  await (await picker).setFiles({ name: 'flow-mixed-geometry.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(pageOverlay(page, 1)).toBeVisible();
}
async function go(page: Page, number: number) {
  await page.getByRole('button', { name: new RegExp(`^Page ${number}\\b`) }).click();
  await expect(pageOverlay(page, number)).toBeVisible();
}
async function inspect(bytes: Uint8Array, editable: boolean) {
  const doc = await getDocument({ data: bytes.slice() }).promise;
  try {
    expect(doc.numPages).toBe(3);
    expect(Boolean((await doc.getAttachments())?.['pdfhub-project.pdfhub.zip'])).toBe(editable);
    const all: string[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      expect([viewport.width, viewport.height, page.rotate]).toEqual([[480, 320, 0], [570, 380, 90], [360, 500, 0]][i - 1]);
      const text = (await page.getTextContent()).items.filter(item => 'str' in item);
      expect(text.some(item => item.str.includes(`SOURCE-CONTROL-${i}`))).toBe(true);
      all.push(text.flatMap(item => item.str.match(/\bAF\d{3}\b/g) ?? []));
      if (i === 2) {
        for (const item of text.filter(item => /\bAF\d{3}\b/.test(item.str))) {
          const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
          // Independent viewport check, not the app's coordinate helpers.
          expect(x).toBeGreaterThan(30);
          expect(x + item.width).toBeLessThan(531);
          expect(y).toBeGreaterThan(54);
          expect(y).toBeLessThan(345);
          expect(Math.abs(item.transform[0])).toBeLessThan(.01);
          expect(item.transform[1]).toBeGreaterThan(1);
        }
      }
    }
    expect(all[0].length).toBeGreaterThan(10);
    expect(all[1].length).toBeGreaterThan(10);
    expect(all[2]).toHaveLength(0);
    expect(all.flat()).toEqual(markers);
    return all;
  } finally { await doc.destroy(); }
}

type PdfCanvas = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
async function assertPaintWithinApprovedBoxes(original: Uint8Array, flattened: Uint8Array, editable: Uint8Array,
    allowed: ReadonlyArray<readonly [number, number, number, number] | null> = [[39.5, 39.5, 440.5, 320], [29.5, 53.5, 530.5, 342.5], null]) {
  const docs = await Promise.all([original, flattened, editable].map(data => getDocument({ data: data.slice(), useSystemFonts: true }).promise));
  try {
    // Coordinates were authored on screen, not inferred from the output.
    for (const [index, rect] of allowed.entries()) {
      const rasters = await Promise.all(docs.map(async doc => {
        const sheet = await doc.getPage(index + 1);
        const viewport = sheet.getViewport({ scale: 2 });
        const width = Math.ceil(viewport.width);
        const height = Math.ceil(viewport.height);
        const { canvas, context } = (doc.canvasFactory as { create(width: number, height: number): PdfCanvas }).create(width, height);
        await sheet.render({ canvas, canvasContext: context, viewport }).promise;
        return context.getImageData(0, 0, width, height);
      }));
      const [before, after, saved] = rasters;
      let changed = 0, outside = 0, mismatch = 0;
      for (let n = 0; n < before.width * before.height; n++) {
        const pixel = n * 4;
        const differs = [0, 1, 2, 3].some(channel => before.data[pixel + channel] !== after.data[pixel + channel]);
        if ([0, 1, 2, 3].some(channel => after.data[pixel + channel] !== saved.data[pixel + channel])) mismatch++;
        if (!differs) continue;
        changed++;
        const x = (n % before.width) / 2;
        const y = Math.floor(n / before.width) / 2;
        if (!rect || x < rect[0] || y < rect[1] || x >= rect[2] || y >= rect[3]) outside++;
      }
      expect(outside, `paint outside approved box on page ${index + 1}`).toBe(0);
      expect(mismatch, `editable and flattened painted differently on page ${index + 1}`).toBe(0);
      if (rect) expect(changed).toBeGreaterThan(50);
      else expect(changed).toBe(0);
    }
  } finally { await Promise.all(docs.map(doc => doc.destroy())); }
}

test('existing PDFs flow only into approved space, preserve rotated geometry, and reopen as one source note', async ({ page, browser }, testInfo) => {
  const source = await PDFDocument.create();
  source.addPage([480, 320]).drawText('SOURCE-CONTROL-1', { x: 15, y: 304, size: 10 });
  const rotated = source.addPage([420, 650]);
  rotated.setCropBox(15, 30, 380, 570);
  rotated.setRotation(degrees(90));
  rotated.drawText('SOURCE-CONTROL-2', { x: 370, y: 55, size: 10, rotate: degrees(90) });
  source.addPage([360, 500]).drawText('SOURCE-CONTROL-3', { x: 18, y: 475, size: 10 });
  const original = await source.save();
  await setup(page);
  await openPdf(page, original, true);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await btn(page, 'Writer Box').click();
  const editor = page.getByLabel('Writer rich text inline editor');
  await expect(editor).toBeVisible();
  await editor.press('Control+A');
  await page.keyboard.insertText('Generated notes');
  await editor.press('Enter');
  await page.keyboard.insertText(markers.join(' '));
  await editor.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await btn(page, 'Enable PDF Auto-flow').click();
  await expect(pageOverlay(page, 1).getByText(/laid-out lines? needs? more space/)).toBeVisible();

  // Deliver available PDFs without creating unrequested pages or losing the source note.
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const [partial] = await Promise.all([page.waitForEvent('download'), btn(page, 'Export flattened PDF').click()]);
  expect(partial.suggestedFilename()).toContain('with-warnings.pdf');
  expect((await PDFDocument.load(await readFile(await partial.path()))).getPageCount()).toBe(3);
  const recoveries: import('@playwright/test').Download[] = [];
  const collect = (download: import('@playwright/test').Download) => recoveries.push(download);
  page.on('download', collect);
  try {
    await btn(page, 'Save').click();
    await expect.poll(() => recoveries.some(d => d.suggestedFilename().endsWith('-editable-with-warnings.pdf'))).toBe(true);
    const pdf = recoveries.find(d => d.suggestedFilename().endsWith('-editable-with-warnings.pdf'))!;
    expect((await PDFDocument.load(await readFile(await pdf.path()))).getPageCount()).toBe(3);
    await expect(page.getByText(/Editable Writer layer not applied.*No pages were added/).first()).toBeVisible();
  } finally { page.off('download', collect); }
  while (await page.getByRole('alert').getByRole('button', { name: 'Dismiss notification', exact: true }).count()) {
    await page.getByRole('alert').getByRole('button', { name: 'Dismiss notification', exact: true }).first().click();
  }

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await go(page, 2);
  await pageOverlay(page, 2).getByRole('button', { name: 'Draw continuation box', exact: true }).click();
  const draw = pageOverlay(page, 2).getByTestId('writer-pdf-flow-draw-surface');
  await draw.scrollIntoViewIfNeeded();
  const box = (await draw.boundingBox())!;
  const click = { x: box.x + box.width * 530 / 570, y: box.y + box.height * 342 / 380 };
  await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 350), click)).toContain('writer-pdf-flow-draw-surface');
  await page.mouse.move(box.x + box.width * 530 / 570, box.y + box.height * 342 / 380);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 30 / 570, box.y + box.height * 54 / 380, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText(/Approval allows DocSpace to paint/)).toBeVisible();
  const approvedBox = (await pageOverlay(page, 2).getByTestId('writer-pdf-flow-slot').boundingBox())!;
  expect(approvedBox.width / box.width).toBeCloseTo(500 / 570, 2);
  expect(approvedBox.height / box.height).toBeCloseTo(288 / 380, 2);
  await btn(page, 'Approve continuation box').click();
  await expect(pageOverlay(page, 2).getByText(/All text fits/)).toBeVisible();
  const layer = pageOverlay(page, 2).getByTestId('writer-flow-preview-layer');
  await expect.poll(() => layer.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(300);
  expect(await pageOverlay(page, 2).locator('[data-writer-v2-element-id]').count()).toBe(0);
  await page.getByRole('tab', { name: 'File', exact: true }).click();

  const [flatten] = await Promise.all([page.waitForEvent('download'), btn(page, 'Export flattened PDF').click()]);
  const flattened = new Uint8Array(await readFile(await flatten.path()));
  const [saved] = await Promise.all([page.waitForEvent('download'), btn(page, 'Save').click()]);
  const editable = new Uint8Array(await readFile(await saved.path()));
  expect(await inspect(editable, true)).toEqual(await inspect(flattened, false));
  await assertPaintWithinApprovedBoxes(original, flattened, editable);
  await Promise.all([
    writeFile(testInfo.outputPath('original.pdf'), original),
    writeFile(testInfo.outputPath('editable.pdf'), editable),
    writeFile(testInfo.outputPath('flattened.pdf'), flattened),
  ]);

  const fresh = await browser.newPage();
  try {
    await setup(fresh);
    await openPdf(fresh, editable, true);
    await fresh.getByRole('tab', { name: 'Write', exact: true }).click();
    await go(fresh, 2);
    await expect(pageOverlay(fresh, 2).getByText(/All text fits/)).toBeVisible();
    await expect(pageOverlay(fresh, 2).getByTestId('writer-pdf-flow-slot')).toBeVisible();
    await pageOverlay(fresh, 2).getByRole('button', { name: 'Edit source note' }).click();
    const restored = fresh.getByLabel('Writer rich text inline editor');
    await expect(restored).toContainText(markers.join(' '));
    expect(await restored.count()).toBe(1);
  } finally { await fresh.close(); }
});

test('only confirmed page insertion adds a blank page, and undo and redo keep the source note', async ({ page }) => {
  const source = await PDFDocument.create();
  source.addPage([480, 320]);
  await setup(page);
  await page.setViewportSize({ width: 1500, height: 1450 });
  await openPdf(page, await source.save(), true);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await btn(page, 'Writer Box').click();
  const editor = page.getByLabel('Writer rich text inline editor');
  await editor.press('Control+A');
  // Deliberately keep the default heading style to exercise oversized-heading flow.
  await page.keyboard.insertText(markers.slice(0, 115).join(' '));
  await editor.press('Control+Enter');
  await btn(page, 'Enable PDF Auto-flow').click();
  await expect(pageOverlay(page, 1).getByText(/laid-out lines? needs? more space/)).toBeVisible();
  const pageTwo = page.getByRole('button', { name: /^Page 2\b/ });
  await expect(pageTwo).toHaveCount(0);

  await page.getByRole('tab', { name: 'Organize', exact: true }).click();
  await btn(page, 'Insert blank page').click();
  const dialog = page.getByRole('dialog', { name: 'Insert Blank Page' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(pageTwo).toHaveCount(0);
  await btn(page, 'Insert blank page').click();
  await dialog.getByRole('combobox').first().selectOption('a4');
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(pageTwo).toBeVisible();
  await btn(page, 'Undo').click();
  await expect(pageTwo).toHaveCount(0);
  await btn(page, 'Redo').click();
  await expect(pageTwo).toBeVisible();
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await go(page, 2);
  const added = pageOverlay(page, 2);
  await expect(added.getByRole('button', { name: 'Draw continuation box' })).toBeVisible();
  await expect(added.getByText(/laid-out lines? needs? more space/)).toBeVisible();
  await added.getByRole('button', { name: 'Edit source note' }).click();
  await expect(editor).toContainText(markers.slice(0, 115).join(' '));
});

async function drawTableSlot(page: Page, action: string, bounds: readonly [number, number, number, number]) {
  const overlay = pageOverlay(page, 2);
  await overlay.getByRole('button', { name: action, exact: true }).click();
  const drawing = overlay.getByTestId('writer-pdf-flow-draw-surface');
  await drawing.scrollIntoViewIfNeeded();
  const [left, top, right, bottom] = bounds;
  const box = (await drawing.boundingBox())!;
  const start = { x: box.x + box.width * right / 570, y: box.y + box.height * bottom / 380 };
  await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid'), start)).toBe('writer-pdf-flow-draw-surface');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * left / 570, box.y + box.height * top / 380, { steps: 8 });
  await page.mouse.up();
  await overlay.getByRole('button', { name: 'Approve continuation box' }).click();
}

test('Writer table approved slots repeat the header and preserve grouped rows, source paint, and editable recovery', async ({ page, browser }, info) => {
  test.setTimeout(65000);
  const doc = await PDFDocument.create();
  const first = doc.addPage([480, 320]);
  first.drawText('BASE-DRAWING-01', { x: 16, y: 299, size: 10 });
  first.drawLine({ start: { x: 390, y: 20 }, end: { x: 452, y: 275 }, thickness: 2 });
  const second = doc.addPage([420, 650]);
  second.setCropBox(15, 30, 380, 570);
  second.setRotation(degrees(90));
  second.drawText('BASE-DRAWING-02', { x: 370, y: 55, size: 10, rotate: degrees(90) });
  second.drawLine({ start: { x: 55, y: 550 }, end: { x: 323, y: 589 }, thickness: 2 });
  doc.addPage([360, 500]).drawText('BASE-DRAWING-03', { x: 18, y: 470, size: 10 });
  const original = await doc.save();
  await setup(page);
  await openPdf(page, original, true);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await btn(page, 'Table').click();
  await pageOverlay(page, 1).click({ position: { x: 100, y: 120 } });
  await expect(pageOverlay(page, 1).locator('[data-writer-table-box-root]')).toBeVisible();
  const [seedFile] = await Promise.all([page.waitForEvent('download'), btn(page, 'Save Project').click()]);
  const zip = await JSZip.loadAsync(await readFile(await seedFile.path()));
  const sourceElements = JSON.parse(await zip.file('writer-elements.json')!.async('string')) as WriterElementV2[];
  expect(sourceElements).toHaveLength(1);
  const table = sourceElements[0];
  const ids = Array.from({ length: 14 }, (_, index) => `DRAWROW${String(index + 1).padStart(2,'0')}`);
  table.rect = { x: 42, y: 80, width: 300, height: 190 };
  table.tableData = {
    columns: [{ id:'row', label:'SLOT-HEADER', width: 140 }, { id:'value', label:'Notes', width: 160 }],
    rows: ids.map((id, index) => ({
      id, height: 26,
      cells: [{ id:`${id}-0`, text:id }, {
        id:`${id}-1`, text:index === 5 ? 'MERGED-DRAWING\nSecond line' : index === 6 ? '' : `notes ${index + 1}`,
        ...(index === 5 ? { rowSpan:2 } : index === 6 ? { mergedInto:{ rowIndex:5, columnIndex:1 } } : {}),
      }],
    })),
  };
  zip.file('writer-elements.json', JSON.stringify(sourceElements));
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: 'drawing-table-fixture.pdfhub.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.generateAsync({ type: 'uint8array' })),
  });
  await expect(pageOverlay(page, 1).locator('[data-writer-table-box-root]').getByText('DRAWROW14')).toBeAttached();
  await pageOverlay(page, 1).locator('[data-writer-v2-element-id]').click({ position: { x: 5, y: 5 } });
  await btn(page, 'Enable PDF Auto-flow').click();
  const willAppend = /All rows included; 1 continuation page\(s\) will be appended on export/;
  await expect(pageOverlay(page, 1).getByText(willAppend)).toBeVisible();

  async function exportFile(name: string) {
    const [output] = await Promise.all([page.waitForEvent('download'), btn(page, name).click()]);
    return new Uint8Array(await readFile(await output.path()));
  }

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const overflowFlat = await exportFile('Export flattened PDF');
  const overflowSaved = await exportFile('Save');
  for (const [bytes, editable] of [[overflowFlat, false], [overflowSaved, true]] as const) {
    const output = await getDocument({ data: bytes.slice() }).promise;
    try {
      expect(output.numPages).toBe(4);
      const attachment = (await output.getAttachments())?.['pdfhub-project.pdfhub.zip'];
      expect(Boolean(attachment)).toBe(editable);
      const order: string[] = [];
      for (let index = 1; index <= 4; index++) {
        const sheet = await output.getPage(index);
        if (index < 4) {
          const viewport = sheet.getViewport({ scale: 1 });
          expect([viewport.width, viewport.height, sheet.rotate]).toEqual([[480,320,0], [570,380,90], [360,500,0]][index - 1]);
        }
        const text = (await sheet.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join(' ');
        const printed = text.match(/DRAWROW\d{2}/g) ?? [];
        if (index < 4) expect(text).toContain(`BASE-DRAWING-0${index}`);
        if (index === 1) expect(printed).toEqual(ids.slice(0, 5));
        if (index === 2 || index === 3) expect(printed).toHaveLength(0);
        if (index === 4) {
          expect(printed).toEqual(ids.slice(5));
          expect(text).toMatch(/DRAWROW06.*MERGED-DRAWING.*DRAWROW07/);
        }
        expect(text.match(/SLOT-HEADER/g) ?? []).toHaveLength(index === 1 || index === 4 ? 1 : 0);
        order.push(...printed);
      }
      expect(order).toEqual(ids);
      if (attachment) {
        const embedded = await JSZip.loadAsync(attachment.content);
        const manifest = JSON.parse(await embedded.file('manifest.json')!.async('text'));
        const storage = manifest.source.originalPdfStorage;
        const restored = storage ? bytes.subarray(0, storage.byteLength)
          : await embedded.file('original.pdf')!.async('uint8array');
        expect(restored).toEqual(original);
      }
    } finally { await output.destroy(); }
  }
  await assertPaintWithinApprovedBoxes(original, overflowFlat, overflowSaved, [[41.5,49.5,342.5,240.5], null, null]);

  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  await go(page, 2);
  await drawTableSlot(page, 'Draw continuation box', [30, 230, 430, 286]);
  await expect(pageOverlay(page, 2).getByText(willAppend)).toBeVisible();
  await drawTableSlot(page, 'Redraw continuation box', [30, 54, 430, 342]);
  await expect(pageOverlay(page, 2).getByText(/All rows fit/)).toBeVisible();
  await expect.poll(() => pageOverlay(page, 2).getByTestId('writer-flow-preview-layer').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(300);

  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const flat = await exportFile('Export flattened PDF');
  const saved = await exportFile('Save');
  for (const [bytes, edit] of [[flat, false], [saved, true]] as const) {
    const output = await getDocument({ data: bytes.slice() }).promise;
    try {
      expect(output.numPages).toBe(3);
      expect(Boolean((await output.getAttachments())?.['pdfhub-project.pdfhub.zip'])).toBe(edit);
      const order: string[] = [];
      for (const [slot, index] of [1, 2, 3].entries()) {
        const sheet = await output.getPage(index);
        const viewport = sheet.getViewport({ scale:1 });
        expect([viewport.width, viewport.height, sheet.rotate]).toEqual([[480,320,0], [570,380,90], [360,500,0]][slot]);
        const entries = (await sheet.getTextContent()).items.filter(item => 'str' in item);
        const text = entries.map(item => item.str).join(' ');
        expect(text).toContain(`BASE-DRAWING-0${index}`);
        expect(text.match(/SLOT-HEADER/g) ?? []).toHaveLength(index < 3 ? 1 : 0);
        if (index === 2) {
          expect(text).toMatch(/DRAWROW06.*MERGED-DRAWING.*DRAWROW07/);
          for (const item of entries.filter(item => /DRAWROW/.test(item.str))) {
            const [x,y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
            expect(x).toBeGreaterThan(30);
            expect(y).toBeGreaterThan(54);
            expect(y).toBeLessThan(342);
            expect(Math.abs(item.transform[0])).toBeLessThan(.01);
          }
        }
        order.push(...text.match(/DRAWROW\d{2}/g) ?? []);
      }
      expect(order).toEqual(ids);
    } finally { await output.destroy(); }
  }
  await assertPaintWithinApprovedBoxes(original, flat, saved, [[41.5,49.5,342.5,240.5], [29.5,53.5,430.5,342.5], null]);
  await Promise.all([writeFile(info.outputPath('original-table-drawing.pdf'), original), writeFile(info.outputPath('flattened-table-drawing.pdf'), flat),
    writeFile(info.outputPath('editable-table-drawing.pdf'), saved)]);

  const fresh = await browser.newPage();
  try {
    await setup(fresh);
    await openPdf(fresh, saved, true);
    await fresh.getByRole('tab', { name: 'Write', exact: true }).click();
    await go(fresh, 2);
    await expect(pageOverlay(fresh, 2).getByText(/All rows fit/)).toBeVisible();
    await pageOverlay(fresh, 2).getByRole('button', { name: 'Edit source table' }).click();
    const properties = fresh.locator('[data-writer-table-properties-dock]');
    await expect(properties).toHaveCount(1);
    await properties.getByRole('combobox', { name: 'Row' }).selectOption({ label:'14' });
    const cell = properties.getByLabel('Selected table cell text');
    await expect(cell).toHaveValue('DRAWROW14');
    await cell.fill('DRAWROW14 UPDATED');
    await cell.blur();
    await expect(pageOverlay(fresh, 1).getByText(/All rows fit/)).toBeVisible();
    await fresh.getByRole('tab', { name: 'File', exact: true }).click();
    const [reexported] = await Promise.all([fresh.waitForEvent('download'),btn(fresh, 'Export flattened PDF').click()]);
    const updated = await getDocument({ data:new Uint8Array(await readFile(await reexported.path())) }).promise;
    try {
      const sheet = await updated.getPage(2);
      expect((await sheet.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join(' ')).toMatch(/DRAWROW14\s+UPDATED/);
    } finally { await updated.destroy(); }
  } finally { await fresh.close(); }
});

test('PDF Writer table selection, cell draft preview and controls stay stable with Auto-flow', async ({ page }) => {
  const doc = await PDFDocument.create();
  doc.addPage([500, 600]);
  await setup(page);
  await page.setViewportSize({ width: 1500, height: 720 });
  await openPdf(page, await doc.save(), true);
  await page.getByRole('tab', { name: 'Write', exact: true }).click();
  const overlay = pageOverlay(page, 1);
  await btn(page, 'Table').click();
  await overlay.click({ position: { x: 100, y: 120 } });
  const table = overlay.locator('[data-writer-table-box-root]');
  await table.dblclick({ position: { x: 20, y: 32 } });
  await expect(page.getByText('Opening editor', { exact: true })).toHaveCount(0);
  const dock = page.locator('[data-writer-table-properties-dock]');
  await expect(dock).toBeVisible();
  await dock.hover();
  await page.mouse.wheel(0, 360);
  await expect.poll(() => dock.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  const appearance = btn(page, 'Appearance');
  await appearance.click();
  const tools = page.getByRole('group', { name: 'Writer appearance tools' });
  await expect(tools.getByRole('button', { name: 'Copy appearance' })).toBeInViewport();
  await tools.getByRole('button', { name: 'Copy appearance' }).click();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await expect(appearance).toBeFocused();

  await btn(page, 'Enable PDF Auto-flow').click();
  const preview = overlay.getByTestId('writer-flow-preview-layer');
  await expect.poll(() => preview.evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBeGreaterThan(300);
  const originalCanvas = await preview.elementHandle();
  await overlay.getByRole('button', { name: 'Edit Auto-flow table' }).click();
  await expect(dock).toBeVisible();
  await expect(preview).toBeVisible();
  expect(await originalCanvas!.evaluate(canvas => canvas.isConnected)).toBe(true);
  await expect(table).toHaveCount(0);
  const pixels = () => preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const before = await pixels();
  const cell = dock.getByLabel('Selected table cell text');
  await cell.fill('Live preview before click');
  await expect.poll(pixels).not.toBe(before);
  await expect(cell).toBeFocused();
  await cell.press('Escape');
  await expect(cell).toHaveValue('A1');
  await expect.poll(pixels).toBe(before);

  await btn(page, 'Turn off').click();
  await expect(preview).toHaveCount(0);
  await table.dblclick({ position: { x: 20, y: 32 } });
  await expect(page.getByText('Opening editor', { exact: true })).toHaveCount(0);
  await cell.fill('Live ordinary table');
  await expect(table.getByText('Live ordinary table')).toBeVisible();
  await cell.press('Escape');
  await expect(table.getByText('Live ordinary table')).toHaveCount(0);
});
