import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { buildTestPdf } from './fixtures/testPdf';

/**
 * Journey 2 — open a real PDF, create a Writer V2 rich text box element on
 * top of it, export the editable project ZIP, reimport it, then export
 * again and compare the two ZIPs' real element/asset counts.
 *
 * Nothing about the export/import pipeline is mocked: "Save Project" and
 * "Open Project" run the app's real exportCurrentWriterProject /
 * importPdfHubWriterProject pipeline, and both downloaded ZIPs are parsed
 * with the real JSZip library (the same one projectZip.ts itself uses) to
 * compare element and asset counts.
 */
test('Writer V2: create, export project ZIP, reimport, element/asset counts match', async ({ page }) => {
  await stubNativeFilePickers(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Browse Files' }).waitFor({ state: 'visible' });

  const pdfBytes = await buildTestPdf({
    bodyLines: ['Journey 2 fixture — Writer V2 project round-trip.'],
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({
    name: 'journey2-fixture.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdfBytes),
  });
  await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 15_000 });

  await page.getByRole('tab', { name: 'Write' }).click();

  // With a PDF already open, "Writer Box" creates/opens the main rich box
  // element directly — no click-to-place interaction needed.
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();

  // First export: real Save Project → real ZIP download.
  const [firstDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project' }).click(),
  ]);
  const firstZipPath = await firstDownload.path();
  expect(firstZipPath).toBeTruthy();

  const fs = await import('node:fs/promises');
  const firstZipBytes = await fs.readFile(firstZipPath as string);
  const firstCounts = await readProjectCounts(firstZipBytes);

  expect(firstCounts.elementCount).toBeGreaterThanOrEqual(1);

  // Reimport the exported project through the app's real hidden file input.
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: 'journey2-project.pdfhub.zip',
    mimeType: 'application/zip',
    buffer: firstZipBytes,
  });
  await expect(page.locator('[data-page="1"]')).toBeVisible({ timeout: 15_000 });

  // Second export, right after reimport — no further edits — should match.
  const [secondDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project' }).click(),
  ]);
  const secondZipPath = await secondDownload.path();
  const secondZipBytes = await fs.readFile(secondZipPath as string);
  const secondCounts = await readProjectCounts(secondZipBytes);

  expect(secondCounts.elementCount).toBe(firstCounts.elementCount);
  expect(secondCounts.assetCount).toBe(firstCounts.assetCount);
});

test('Writer V2: export a blank two-page document without a source PDF', async ({ page }) => {
  await stubNativeFilePickers(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Write' }).click();
  await page.getByRole('button', { name: 'Blank Doc', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'New Blank Document' });
  await dialog.getByLabel('Document name').fill('Blank export check');
  await dialog.getByLabel('Initial pages').fill('2');
  await dialog.getByLabel('Page template').selectOption('ruled');
  await dialog.getByLabel('Margins').selectOption('narrow');
  await dialog.getByRole('button', { name: 'Create Writer document' }).click();
  await page.getByRole('button', { name: 'Writer Box', exact: true }).click();
  await page.getByTestId('writer-blank-page-canvas').first().click({ position: { x: 120, y: 150 } });

  const [projectDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project' }).click(),
  ]);
  const projectBytes = await readFile(await projectDownload.path());
  const zip = await JSZip.loadAsync(projectBytes);
  const meta = zip.file('writer-document-meta.json');
  expect(meta).not.toBeNull();
  expect(JSON.parse(await meta!.async('text'))).toMatchObject({
    mode: 'blankDocument', title: 'Blank export check', pageCount: 2,
    pageSetup: { marginLeft: 36, pageTemplate: { kind: 'ruled', spacing: 24 } },
  });
  expect(zip.file('original.pdf')).toBeNull();
  expect((await readProjectCounts(projectBytes)).elementCount).toBe(1);

  await page.reload();
  await page.getByRole('tab', { name: 'Write' }).click();
  await page.getByLabel('Import editable Writer project or PDF').setInputFiles({
    name: 'blank-writer.pdfhub.zip', mimeType: 'application/zip', buffer: projectBytes,
  });
  await expect(page.getByTestId('writer-blank-document-title')).toHaveText('Blank export check');
  await expect(page.getByTestId('writer-blank-page-canvas')).toHaveCount(2);
  await expect(page.getByTestId('writer-page-template-background').first()).toHaveAttribute('data-template-kind', 'ruled');

  const [pdfDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Flatten', exact: true }).click(),
  ]);
  const pdf = await PDFDocument.load(await readFile(await pdfDownload.path()));
  expect(pdf.getPageCount()).toBe(2);
});

async function readProjectCounts(zipBytes: Buffer): Promise<{ elementCount: number; assetCount: number }> {
  const zip = await JSZip.loadAsync(zipBytes);
  const elementsFile = zip.file('writer-elements.json');
  const assetsFile = zip.file('writer-assets.json');
  if (!elementsFile || !assetsFile) {
    throw new Error('Project ZIP is missing writer-elements.json or writer-assets.json');
  }

  const elements = JSON.parse(await elementsFile.async('string'));
  const assets = JSON.parse(await assetsFile.async('string'));

  return {
    elementCount: Array.isArray(elements) ? elements.length : 0,
    assetCount: Array.isArray(assets) ? assets.length : 0,
  };
}
