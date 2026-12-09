import { test, expect } from '@playwright/test';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { persistWp05SyntheticEvidence } from './fixtures/wp05Evidence';

test('mixed sheet preserves native CAD tags and adds only missing rotated scan text', async ({ page }) => {
  test.setTimeout(120_000);
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1050;
    canvas.height = 345;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 3;
    ctx.strokeRect(18, 22, 1000, 270);
    ctx.beginPath();
    ctx.moveTo(18, 155); ctx.lineTo(1018, 155);
    ctx.moveTo(610, 22); ctx.lineTo(610, 292);
    ctx.stroke();
    ctx.fillStyle = 'black';
    ctx.font = 'bold 56px Arial, sans-serif';
    ctx.fillText('VALVE', 68, 116);
    ctx.fillText('37 BAR', 685, 116);
    ctx.fillText('SLEEVE', 68, 247);
    ctx.fillText('ACTUATOR', 685, 247);
    return canvas.toDataURL().split(',')[1]!;
  });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mixed = pdf.addPage([560, 740]);
  mixed.setCropBox(32, 40, 480, 650);
  mixed.setRotation(degrees(90));
  const scan = await pdf.embedPng(Buffer.from(encoded, 'base64'));
  mixed.drawImage(scan, { x: 400, y: 130, width: 350, height: 115, rotate: degrees(90) });
  mixed.drawText('CAD-427A', { x: 212, y: 147, size: 16, font, rotate: degrees(90) });
  // The same scanned word already has an invisible native text layer at its
  // physical position. Keep that original layer and don't add another copy.
  mixed.drawText('SLEEVE', { x: 400 - 115 + 247 / 3, y: 130 + 68 / 3, size: 19, font, rotate: degrees(90), opacity: 0 });
  const native = pdf.addPage([560, 740]);
  native.drawText('CONTROL-518', { x: 80, y: 550, size: 16, font });
  const input = new Uint8Array(await pdf.save());
  await persistWp05SyntheticEvidence('wp05-mixed-source.pdf', Buffer.from(input));

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  await chooser.setFiles({ name: 'mixed-rotated.pdf', mimeType: 'application/pdf', buffer: Buffer.from(input) });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await expect(page.getByRole('radio', { name: /all/i })).toBeChecked();
  await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.', { timeout: 90_000 });
  const search = page.getByRole('textbox', { name: 'Search OCR text' });
  await search.fill('CAD-427A');
  await expect(page.getByTestId('ocr-search-match').first()).toContainText('CAD-427A');
  await search.fill('ACTUATOR');
  await expect(page.getByTestId('ocr-search-match').first()).toContainText('ACTUATOR');

  // Inspect emitted Word bytes: retain the real rotated image placement and
  // searchable native text. No synthetic DOCX or image fixture is substituted.
  const [wordDownload]=await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ocr-export-docx-btn').click(),
  ]);
  const wordStream=await wordDownload.createReadStream();
  if(!wordStream)throw new Error('Word export returned no bytes');
  const wordChunks:Buffer[]=[];
  for await(const chunk of wordStream)wordChunks.push(Buffer.from(chunk));
  const wordZip=await JSZip.loadAsync(Buffer.concat(wordChunks));
  const xml=await wordZip.file('word/document.xml')!.async('text');
  expect(xml).toContain('CAD-427A');
  expect(xml).toContain('CONTROL-518');
  expect(xml).toMatch(/<w:drawing[ >]/);
  const media=Object.keys(wordZip.files).filter(name=>/^word\/media\/.*\.png$/i.test(name));
  expect(media.length).toBeGreaterThan(0);
  const relationships=await wordZip.file('word/_rels/document.xml.rels')!.async('text');
  expect(relationships).toContain('/image');
  expect(Array.from((await wordZip.file(media[0])!.async('uint8array')).slice(0,8))).toEqual([137,80,78,71,13,10,26,10]);

  // Inspect native project output so the test cannot pass through the
  // whole-page fallback by accident.
  await page.getByRole('tab', { name: 'Write' }).click();
  const [project] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save Project' }).click(),
  ]);
  const projectStream = await project.createReadStream();
  if (!projectStream) throw new Error('OCR project download has no bytes');
  const projectChunks: Buffer[] = [];
  for await (const chunk of projectStream) projectChunks.push(Buffer.from(chunk));
  const zip = await JSZip.loadAsync(Buffer.concat(projectChunks));
  const data = JSON.parse(await zip.file('ocr/result.json')!.async('text'));
  expect(data.pages[0].diagnostics.map((item: { code: string }) => item.code)).toContain('OCR_MIXED_IMAGE_REGIONS');
  expect(data.pages[0].words.filter((item: { source?: string }) => item.source === 'native-pdf')
    .map((item: { text: string }) => item.text).sort()).toEqual(['CAD-427A', 'SLEEVE']);
  expect(data.pages[1].pageType).toBe('bornDigital');
  expect(data.pages[1].diagnostics.map((item: { code: string }) => item.code)).toContain('OCR_NATIVE_RASTER_SKIPPED');
  expect(data.pages[0].diagnostics.map((item: { code: string }) => item.code)).not.toContain('OCR_NATIVE_RASTER_SKIPPED');

  for (const mode of ['word', 'line'] as const) {
    if (mode === 'line') {
      await page.getByTestId('ocr-searchable-advanced-settings').locator('summary').click();
      await page.getByTestId('ocr-searchable-layer-mode').selectOption('line');
    }
    await page.getByTestId('ocr-searchable-pdf-export-button').click();
    const receipt = page.getByTestId('ocr-searchable-pdf-message');
    await expect(receipt).toContainText('Searchable PDF created');
    await expect(receipt).toContainText('OCR text added: 1.');
    await expect(receipt).toContainText('Existing searchable text kept (confirmed): 1–2.');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('ocr-searchable-pdf-download-button').click(),
    ]);
    const stream = await download.createReadStream();
    if (!stream) throw new Error('Searchable PDF download has no bytes');
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    await persistWp05SyntheticEvidence(`wp05-mixed-${mode}.pdf`, bytes);
    const result = await getDocument({ data: new Uint8Array(bytes) }).promise;
    try {
      expect(result.numPages).toBe(2);
      const mixedPage = await result.getPage(1);
      expect(mixedPage.rotate).toBe(90);
      expect(mixedPage.view).toEqual([32, 40, 512, 690]);
      const text = (await mixedPage.getTextContent()).items.map((item) => 'str' in item ? item.str : '').join(' ').replace(/\s+/g, ' ');
      process.stdout.write(`WP05_MIXED ${mode} ${JSON.stringify(text)}\n`);
      for (const token of ['CAD-427A', 'SLEEVE', 'VALVE', 'ACTUATOR', '37 BAR']) {
        expect(text.split(token)).toHaveLength(2);
      }
      expect((await (await result.getPage(2)).getTextContent()).items
        .map((item) => 'str' in item ? item.str : '').join(' ')).toBe('CONTROL-518');
    } finally {
      await result.destroy();
    }
  }
});
