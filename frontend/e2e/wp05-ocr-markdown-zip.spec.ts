import { expect, test, type Download, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { jumpToPhase8gPage } from './phase8gBrowserBenchmarkSupport';

test.use({ viewport: { width: 1440, height: 900 } });

async function buildTwoPageRotatedPhase5Pdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 1: Native intro prose + formula + closing prose (595 x 842)
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Every particle in the universe attracts every other particle.', {
    x: 60,
    y: 720,
    size: 13,
    font,
    color: rgb(0, 0, 0),
  });
  p1.drawText('F = G m1 m2 / r2 (garbled scan formula)', {
    x: 90,
    y: 590,
    size: 14,
    font,
    color: rgb(0, 0, 0),
  });
  p1.drawText('Thus the gravitational force acts strictly along the joining line.', {
    x: 60,
    y: 440,
    size: 13,
    font,
    color: rgb(0, 0, 0),
  });

  // Page 2: 90-degree rotated page with offset CropBox [70, 100, 470, 520]
  // Visually portrait/landscape rotated with orbit ellipse figure on left & laws text on right
  const p2 = doc.addPage([540, 720]);
  p2.setCropBox(70, 100, 470, 520);
  p2.setRotation(degrees(90));
  p2.drawEllipse({
    x: 200,
    y: 510,
    xScale: 55,
    yScale: 35,
    borderWidth: 2,
    borderColor: rgb(0.1, 0.2, 0.7),
  });
  p2.drawText('ANCHOR HARMONIC LAW T2 PROPORTIONAL TO R3', {
    x: 240,
    y: 230,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });

  return new Uint8Array(await doc.save());
}

async function readDownloadBytes(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  if (!stream) {
    throw new Error('Download stream unavailable');
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  await download.delete();
  return Buffer.concat(chunks);
}

async function activateOcrAreaTool(page: Page) {
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();
}

async function drawMarkedOcrArea(input: {
  page: Page;
  pageNumber: number;
  normRect: { x: number; y: number; width: number; height: number };
  markButtonTestId:
    | 'ocr-document-region-mark-equation'
    | 'ocr-document-region-mark-figure'
    | 'ocr-document-region-mark-complex-table';
}) {
  const { page, pageNumber, normRect, markButtonTestId } = input;
  if (pageNumber > 1) {
    await jumpToPhase8gPage(page, pageNumber);
  }
  await activateOcrAreaTool(page);

  const capture = page.locator(`[data-page="${pageNumber}"]`).getByTestId('writer-overlay-capture');
  await expect(capture).toBeVisible({ timeout: 20_000 });
  await capture.scrollIntoViewIfNeeded();
  const box = await capture.boundingBox();
  if (!box) {
    throw new Error(`Missing overlay capture box for page ${pageNumber}`);
  }

  const startX = box.x + box.width * normRect.x;
  const startY = box.y + box.height * normRect.y;
  const endX = startX + box.width * normRect.width;
  const endY = startY + box.height * normRect.height;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();

  const picker = page.getByTestId('ocr-document-region-mode-picker');
  await expect(picker).toBeVisible({ timeout: 10_000 });
  await picker.getByTestId(markButtonTestId).click();
}

function isPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
  );
}

test('Phase 5 compiled browser: Equation/Figure marks, MathJax SVG confirm gate, Markdown + ZIP assets, rotated CropBox & reopen', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const pdfBytes = await buildTwoPageRotatedPhase5Pdf();
  await stubNativeFilePickers(page);
  await page.goto('./');

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({
    name: 'phase5-rotated-cropbox.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdfBytes),
  });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 30_000 });

  // Run fast native/document OCR so both pages have full coverage & Page 1 prose + formula blocks
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-export-download-btn')).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByTestId('ocr-export-coverage-count')).toContainText('2/2');

  // 1) Mark Page 1 mid formula as Equation (covering y=590/842 ~ 0.28..0.33 from top)
  await drawMarkedOcrArea({
    page,
    pageNumber: 1,
    normRect: { x: 0.12, y: 0.27, width: 0.56, height: 0.06 },
    markButtonTestId: 'ocr-document-region-mark-equation',
  });

  // 2) Mark Page 2 rotated CropBox graphic as Figure
  await drawMarkedOcrArea({
    page,
    pageNumber: 2,
    normRect: { x: 0.10, y: 0.12, width: 0.40, height: 0.36 },
    markButtonTestId: 'ocr-document-region-mark-figure',
  });

  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await expect(page.getByTestId('ocr-region-row')).toHaveCount(2, { timeout: 15_000 });

  // 3) Before confirming Equation LaTeX: standalone .md has NO broken assets/, ZIP preserves BOTH source crops
  const [preMdDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ocr-export-download-btn').click(),
  ]);
  const preMd = (await readDownloadBytes(preMdDl)).toString('utf8');
  expect(preMd).not.toContain('assets/');
  expect(preMd).toContain('[Unresolved Equation (Page 1');
  expect(preMd).toContain('[Unresolved Figure (Page 2');
  expect(preMd).toContain('Every particle in the universe attracts every other particle.');
  expect(preMd).toContain('Thus the gravitational force acts strictly along the joining line.');
  expect(preMd).not.toContain('garbled scan formula');

  const [preZipDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ocr-export-download-zip-btn').click(),
  ]);
  const preZipBuf = await readDownloadBytes(preZipDl);
  const preZip = await JSZip.loadAsync(preZipBuf);
  const preZipDoc = await preZip.file('document.md')?.async('string');
  expect(preZipDoc).toBeTruthy();
  const preLinks = Array.from(preZipDoc!.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)).map((m) => m[1]!);
  expect(preLinks).toEqual(['assets/page-1-1.png', 'assets/page-2-1.png']);
  for (const relPath of preLinks) {
    const pngBytes = await preZip.file(relPath)?.async('uint8array');
    expect(pngBytes).toBeTruthy();
    expect(isPngSignature(pngBytes!)).toBe(true);
    expect(pngBytes!.byteLength).toBeGreaterThan(100);
  }
  await expect(page.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-zip-peak-live-crops', '1');

  // 4) Select Equation region in UI -> MathJax <svg> preview -> Save and confirm -> edit clears confirmation -> re-confirm
  await page.getByTestId('ocr-region-select').first().click();
  const eqEditor = page.getByTestId('ocr-region-equation-editor');
  await expect(eqEditor).toBeVisible();
  await eqEditor.fill('F=Gm_1m_2/r^2');

  const svgContainer = page.getByTestId('ocr-region-equation-svg');
  await expect(svgContainer.locator('svg')).toHaveCount(1);
  expect(await svgContainer.locator('img').count()).toBe(0);

  // Before clicking Save and confirm, badge remains unresolved
  await expect(page.getByTestId('ocr-region-equation-status')).toHaveText('Unresolved (exports crop)');
  await page.getByTestId('ocr-region-save-confirm-latex').click();
  await expect(page.getByTestId('ocr-region-equation-status')).toHaveText('Confirmed LaTeX');

  // Editing confirmed expression clears confirmation until saved again
  await eqEditor.fill('G=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}');
  await expect(page.getByTestId('ocr-region-equation-status')).toHaveText('Unresolved (exports crop)');
  await page.getByTestId('ocr-region-save-confirm-latex').click();
  await expect(page.getByTestId('ocr-region-equation-status')).toHaveText('Confirmed LaTeX');

  await expect(page.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-verified-equations', '1');
  await expect(page.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-unresolved-regions', '1');

  // 5) Download confirmed standalone .md & .zip -> verified LaTeX emitted, only rotated Figure cropped
  const [postMdDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ocr-export-download-btn').click(),
  ]);
  const postMd = (await readDownloadBytes(postMdDl)).toString('utf8');
  expect(postMd).not.toContain('assets/');
  expect(postMd).toContain('$$\nG=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}\n$$');
  expect(postMd).toContain('Every particle in the universe attracts every other particle.');
  expect(postMd).toContain('Thus the gravitational force acts strictly along the joining line.');
  expect(postMd).toContain('[Unresolved Figure (Page 2');

  const [postZipDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ocr-export-download-zip-btn').click(),
  ]);
  const postZipBuf = await readDownloadBytes(postZipDl);
  const postZip = await JSZip.loadAsync(postZipBuf);
  const postZipDoc = await postZip.file('document.md')?.async('string');
  expect(postZipDoc).toContain('$$\nG=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}\n$$');
  const postLinks = Array.from(postZipDoc!.matchAll(/!\[[^\]]*\]\((assets\/[^)]+)\)/g)).map((m) => m[1]!);
  expect(postLinks).toEqual(['assets/page-2-1.png']);
  expect(postZip.file('assets/page-1-1.png')).toBeNull();
  const rotPng = await postZip.file('assets/page-2-1.png')?.async('uint8array');
  expect(rotPng).toBeTruthy();
  expect(isPngSignature(rotPng!)).toBe(true);
  await expect(page.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-zip-crop-count', '1');
  await expect(page.getByTestId('ocr-structured-export-panel')).toHaveAttribute('data-zip-peak-live-crops', '1');

  // 6) Save project .pdfhub.zip and reopen in a clean browser context -> verified state + rotated geometry survive
  await page.getByRole('tab', { name: 'Write' }).click();
  const [projDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 25_000 }),
    page.getByRole('button', { name: 'Save Project' }).click({ timeout: 10_000 }),
  ]);
  const projectZipBuf = await readDownloadBytes(projDl);
  const parsedProjectZip = await JSZip.loadAsync(projectZipBuf);
  const savedRegionsRaw = await parsedProjectZip.file('ocr/regions.json')?.async('string');
  expect(savedRegionsRaw).toBeTruthy();
  const savedRegions = JSON.parse(savedRegionsRaw!) as Array<{
    pageIndex: number;
    exportMark?: string;
    reviewedLatex?: string;
    latexConfirmed?: boolean;
    bbox: { x: number; y: number; width: number; height: number };
    geometryProvenance?: string;
  }>;
  expect(savedRegions).toHaveLength(2);
  const rotFigSaved = savedRegions.find((r) => r.exportMark === 'figure');
  expect(rotFigSaved?.geometryProvenance).toBe('pdf-user-space-v2');
  expect(rotFigSaved?.bbox.x).toBeGreaterThanOrEqual(70);
  expect(rotFigSaved?.bbox.y).toBeGreaterThanOrEqual(100);
  expect(rotFigSaved?.bbox.x + rotFigSaved!.bbox.width).toBeLessThanOrEqual(540);
  expect(rotFigSaved?.bbox.y + rotFigSaved!.bbox.height).toBeLessThanOrEqual(620);

  const freshCtx = await browser.newContext();
  try {
    const reopened = await freshCtx.newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab', { name: 'Write' }).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name: 'phase5-roundtrip.pdfhub.zip',
      mimeType: 'application/zip',
      buffer: projectZipBuf,
    });
    await expect(reopened.locator('[data-page="1"] canvas')).toBeVisible({ timeout: 25_000 });
    await reopened.getByRole('button', { name: 'OCR', exact: true }).click();
    await reopened.getByRole('button', { name: 'Read areas', exact: true }).click({ timeout: 10_000 });
    const areaReview = reopened.getByRole('region', { name: 'OCR area review' });
    await expect(areaReview).toBeVisible();
    await expect(areaReview.getByTestId('ocr-region-row')).toHaveCount(2, { timeout: 15_000 });
    await areaReview.getByRole('button', { name: /equation · confirmed Page 1/ }).click({ timeout: 10_000 });
    await expect(reopened.getByTestId('ocr-region-equation-status')).toHaveText('Confirmed LaTeX');
    await expect(reopened.getByTestId('ocr-export-preview')).toContainText('G=6.67\\times10^{-11}');
  } finally {
    await freshCtx.close();
  }

  expect(pageErrors).toEqual([]);
});
