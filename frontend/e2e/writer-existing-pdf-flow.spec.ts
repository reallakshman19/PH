import { expect, test, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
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
async function assertPaintWithinApprovedBoxes(original: Uint8Array, flattened: Uint8Array, editable: Uint8Array) {
  const docs = await Promise.all([original, flattened, editable].map(data => getDocument({ data: data.slice(), useSystemFonts: true }).promise));
  try {
    // Coordinates were authored on screen, not inferred from the output.
    const allowed = [[39.5, 39.5, 440.5, 320], [29.5, 53.5, 530.5, 342.5], null] as const;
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

  // Both output commands refuse partial files; the editor remains available.
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await btn(page, 'Export flattened PDF').click();
  await expect(page.getByText(/do not fit.*No pages were added/)).toBeVisible();
  await btn(page, 'Save').click();
  await expect(page.getByText(/Cannot safely save Writer content.*No pages were added/)).toBeVisible();
  while (await page.getByRole('alert').getByRole('button', { name: 'Close', exact: true }).count()) {
    await page.getByRole('alert').getByRole('button', { name: 'Close', exact: true }).first().click();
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
  await expect(page.getByText(/Approval allows PDF Hub to paint/)).toBeVisible();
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
