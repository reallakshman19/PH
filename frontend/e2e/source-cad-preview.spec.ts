import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function open(page: Page) {
  await stubNativeFilePickers(page);
  const pdf = await PDFDocument.create();
  const p = pdf.addPage([500, 400]);
  p.drawLine({ start: { x: 40, y: 300 }, end: { x: 250, y: 300 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawLine({ start: { x: 350, y: 90 }, end: { x: 450, y: 90 }, thickness: 5, color: rgb(0, 0, 0) });
  p.drawText('REFERENCE LABEL ONLY', { x: 40, y: 220, size: 13 });
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse Files' }).click()]);
  await chooser.setFiles({ name: 'source-scene.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByTitle('Takeoff', { exact: true }).click();
  const port = page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
  return port;
}

test('reference and editable paths are separate and preview edits can be undone', async ({ page }) => {
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 1: 2 source paths');
  await expect(preview.getByRole('button', { name: 'PDF reference' })).toHaveAttribute('aria-pressed', 'true');
  const canvas = preview.getByTestId('source-cad-canvas');
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({ w: n.clientWidth, h: n.clientHeight }));
  const scale = Math.min(dims.w/500, dims.h/400);
  const pixels = () => canvas.evaluate((n: HTMLCanvasElement) => n.toDataURL());
  const source = await pixels();
  await preview.getByRole('button', { name: 'Paths only' }).click();
  const before = await pixels();
  expect(before).not.toBe(source);
  await canvas.click({ position: { x: 100*scale, y: 100*scale } });
  await expect(preview.getByTestId('source-cad-selected')).toBeVisible();
  await preview.getByRole('button', { name: 'Hide path' }).click();
  expect(await pixels()).not.toBe(before);
  await preview.getByRole('button', { name: 'Undo preview edit' }).click();
  expect(await pixels()).toBe(before);
  await preview.getByRole('button', { name: 'PDF reference' }).click();
  expect(await pixels()).toBe(source);
  await expect(port.getByTestId('vector-port-status')).toHaveText('CAD preview ready. No annotations were added.');
  await page.getByRole('button', { name: 'Return to 2D' }).click();
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});

test('Port Region reports geometry outside the selection and adds no annotations', async ({ page }) => {
  const port = await open(page);
  await port.getByTestId('port-region-vectors-btn').click();
  const roi = page.locator('[data-page="1"]').getByTestId('vector-roi-capture-layer');
  const box = await roi.boundingBox();
  if (!box) throw new Error('No selection overlay');
  await page.mouse.move(box.x + box.width*20/500, box.y+box.height*70/400);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width*270/500, box.y+box.height*135/400, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('source-cad-count')).toHaveText('Page 1 region: 1 source path');
  await expect(page.getByTestId('source-cad-receipt')).toContainText('1 outside selection');
  await expect(port.getByTestId('vector-port-status')).toContainText('No annotations were added');
});

test('CAD path edits survive Save Project and reopen in an independent browser context', async ({ page, browser }) => {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { default: JSZip } = await import('jszip');
  const port = await open(page);
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await preview.getByRole('button', { name: 'Paths only' }).click();
  const canvas = preview.getByTestId('source-cad-canvas');
  const dims = await canvas.evaluate((n: HTMLCanvasElement) => ({ w: n.clientWidth, h: n.clientHeight }));
  const scale = Math.min(dims.w/500, dims.h/400);
  const reference = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  await canvas.click({ position: { x: 100*scale, y: 100*scale } });
  const selected = await preview.getByTestId('source-cad-selected').textContent();
  expect(selected).toMatch(/Selected: cad-op-path-1-/);
  await preview.getByRole('button', { name: 'Nudge right' }).click();
  await preview.getByRole('button', { name: 'Hide path' }).click();
  const edited = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
  expect(edited).not.toBe(reference);
  const drawingSamples = (target: typeof canvas) => target.evaluate((node: HTMLCanvasElement) => {
    const s = Math.min(node.width / 500, node.height / 400);
    const ctx = node.getContext('2d')!;
    return [[100,100],[400,310]].map(([x,y]) => ctx.getImageData(Math.round(x*s), Math.round(y*s), 1, 1).data[0]);
  });
  const samples = await drawingSamples(canvas);
  expect(samples).toEqual([255, 0]); // hidden path is white; untouched line is still black.

  await page.getByRole('button', { name: 'Return to 2D' }).click();
  await page.getByRole('tab', { name: 'Write' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Save Project',exact:true }).click(),
  ]);
  const archive = await readFile(await download.path());
  const zip = await JSZip.loadAsync(archive);
  const pdfBytes = await zip.file('original.pdf')!.async('uint8array');
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('text'));
  expect(manifest.cadProject).toMatchObject({
    version: 1,
    sourcePdfSha256: 'sha256:' + createHash('sha256').update(pdfBytes).digest('hex'),
    edits: [{ pageNumber: 1, pathId: selected!.replace('Selected: ', ''), x: 4, y: 0, hidden: true }],
  });
  const pdf = await PDFDocument.load(pdfBytes);
  expect(pdf.getPages()[0].node.Annots()?.size() ?? 0).toBe(0);

  const fresh = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  try {
    const restored = await fresh.newPage();
    await stubNativeFilePickers(restored);
    await restored.goto(new URL('/Pdf-Hub/', page.url()).href);
    await restored.getByRole('tab', { name: 'Write' }).click();
    await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'cad-restored.pdfhub.zip', mimeType: 'application/zip', buffer: archive,
    });
    await expect(restored.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 30000 });
    const inspector = restored.getByTestId('pdf-vector-port-panel');
    if (!(await inspector.isVisible())) await restored.getByTitle('Takeoff', { exact: true }).click();
    await inspector.getByRole('button', { name: 'CAD Shapes', exact: true }).click();
    await inspector.getByTestId('port-page-vectors-btn').click();
    const reopened = restored.getByTestId('source-cad-preview');
    await expect(reopened.getByTestId('source-cad-project-count')).toContainText('1 CAD edit');
    await reopened.getByRole('button', { name:'Paths only' }).click();
    const reopenedCanvas = reopened.getByTestId('source-cad-canvas');
    expect(await drawingSamples(reopenedCanvas)).toEqual(samples);

    // Ordinals alone aren't authority. A validly shaped edit with the wrong geometry hash stays unapplied.
    manifest.cadProject.edits[0].pathSha256 = 'sha256:' + 'e'.repeat(64);
    zip.file('manifest.json', JSON.stringify(manifest));
    const negativeContext = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    try {
      const mismatch = await negativeContext.newPage();
      await stubNativeFilePickers(mismatch);
      await mismatch.goto(new URL('/Pdf-Hub/', page.url()).href);
      await mismatch.getByRole('tab', { name: 'Write' }).click();
      await mismatch.getByLabel('Import editable Writer project or PDF').setInputFiles({
        name: 'cad-mismatched-path.pdfhub.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }),
      });
      await expect(mismatch.locator('[data-page="1"] canvas').first()).toBeVisible({ timeout: 30000 });
      const inspector = mismatch.getByTestId('pdf-vector-port-panel');
      if (!(await inspector.isVisible())) await mismatch.getByTitle('Takeoff', { exact: true }).click();
      await inspector.getByRole('button', { name: 'CAD Shapes', exact:true }).click();
      await inspector.getByTestId('port-page-vectors-btn').click();
      const unchanged = mismatch.getByTestId('source-cad-preview');
      await expect(unchanged.getByText('1 saved CAD edits did not match a source path and were not applied.')).toBeVisible();
      await unchanged.getByRole('button', { name:'Paths only' }).click();
      expect(await drawingSamples(unchanged.getByTestId('source-cad-canvas'))).toEqual([0,0]);
    } finally { await negativeContext.close(); }
  } finally { await fresh.close(); }
});
