import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { WriterElementV2 } from '../src/core/writer-v2/types';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { concatTransformationMatrix, degrees, PDFDocument, popGraphicsState, pushGraphicsState, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('reviews a ruled PDF table and confirms a source formula on a rotated CropBox', async ({ page, browser }) => {
  test.setTimeout(210_000);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([630, 560]);
  sheet.setCropBox(20, 30, 580, 500);
  sheet.setRotation(degrees(90));
  // PDF.js projects this page as the same 500 × 580 upright table while
  // native PDF text keeps its rotated transform and offset source coordinates.
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(0, 1, -1, 0, 600, 30));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const columns = [72, 190, 310, 428];
  const rows = [252, 312, 372, 432, 492];
  for (const x of columns) {
    sheet.drawLine({ start: { x, y: 252 }, end: { x, y: 492 }, thickness: 2 });
  }
  for (const y of rows) {
    sheet.drawLine({ start: { x: 72, y }, end: { x: 428, y }, thickness: 2 });
  }
  for (const [row, values] of [['', 'Reading', 'Unit'], ['Sample A', '-9.77', 'm/s'], ['Sample B', '12', 'm/s'], ['Sample C', '', 'm/s']].entries()) {
    for (const [column, text] of values.entries()) {
      if (text) sheet.drawText(text, { x: columns[column] + 10, y: 454 - row * 60, size: 16, font });
    }
  }
  const formulaBase = '6.50(2) × 10';
  const formulaX = columns[1] + 10;
  const formulaY = 274;
  sheet.drawText(formulaBase, { x: formulaX, y: formulaY, size: 16, font });
  sheet.drawText('-4', { x: formulaX + font.widthOfTextAtSize(formulaBase, 16) + 1, y: formulaY + 7, size: 10, font });
  sheet.pushOperators(popGraphicsState());

  await stubNativeFilePickers(page);
  await page.goto('./');
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Browse Files' }).click(),
  ]);
  const original=Buffer.from(await pdf.save());
  await picker.setFiles({ name: 'ruled-readings.pdf', mimeType: 'application/pdf', buffer: original });
  await expect(page.locator('[data-page="1"] canvas')).toBeVisible();
  await page.getByRole('button', { name: 'OCR', exact: true }).click();
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /OCR Area/ }).click();
  const capture = page.locator('[data-page="1"]').getByTestId('writer-overlay-capture');
  const bounds = await capture.boundingBox();
  if (!bounds) throw new Error('OCR selection surface is unavailable');
  await page.mouse.move(bounds.x + bounds.width * 0.128, bounds.y + bounds.height * 0.138);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.872, bounds.y + bounds.height * 0.58, { steps: 8 });
  await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button', { name: 'text', exact: true }).click();
  await page.getByTestId('ocr-region-select').click();

  const review = page.getByRole('region', { name: 'Verified table' });
  const read = review.getByRole('button', { name: 'Read ruled table' });
  const choose = (row: number, column: number) =>
    review.getByRole('button', { name: 'Row ' + row + ', column ' + column, exact: true });
  const input = review.getByRole('textbox', { name: 'Cell value' });
  const compareRequests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/ocr-models/verified-table-')) compareRequests.push(request.url());
  });
  await read.click();
  const table = review.getByRole('table', { name: 'Detected table cells' });
  await expect(table.locator('tr')).toHaveCount(4, { timeout: 45_000 });
  await expect(table.locator('td')).toHaveCount(12);

  await choose(1, 1).click();
  await expect(review.getByRole('img', { name: 'Original PDF cell crop' })).toBeVisible();
  await input.fill('');
  await review.getByRole('button', { name: 'Confirm blank' }).click();
  await choose(2, 2).click();
  await input.fill('-9.77');
  await review.getByRole('button', { name: 'Confirm cell', exact: true }).click();

  const draftFormula = review.getByRole('button', { name: 'Draft formula from PDF text' });
  await choose(4, 1).click();
  await draftFormula.click();
  await expect(review.getByText('This cell has no verified scientific notation in its PDF text.')).toBeVisible();
  await choose(4, 2).click();
  const latex = '6.50(2) \\times 10^{-4}';
  await draftFormula.click();
  const formula = review.getByRole('group', { name: 'Native formula draft' });
  await expect(formula.getByText(latex, { exact: true })).toBeVisible();
  await expect(formula.locator('svg')).toBeVisible();
  await expect(review.getByRole('img', { name: 'Original PDF cell crop' })).toBeVisible();
  await expect(input).not.toHaveValue(latex);
  await formula.getByRole('button', { name: 'Edit formula' }).click();
  await expect(formula.getByRole('textbox', { name: 'Edit formula draft' })).toHaveValue(latex);
  await formula.getByRole('button', { name: 'Use formula draft' }).click();
  await expect(input).toHaveValue(latex);
  await expect(review.getByText('2 of 12 cells confirmed.')).toBeVisible();
  await review.getByRole('button', { name: 'Confirm cell', exact: true }).click();

  await choose(2, 2).click();
  await read.click();
  await expect(read).toBeEnabled({ timeout: 45_000 });
  await expect(review.getByText('3 of 12 cells confirmed.')).toBeVisible();
  await expect(input).toHaveValue('-9.77');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    review.getByRole('button', { name: 'Export reviewed CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('page-1-verified-table-partial.csv');
  const downloaded = await download.path();
  const csv = await readFile(downloaded, 'utf8');
  expect(csv).toContain('"","[unresolved]","[unresolved]"\r\n"[unresolved]","-9.77","[unresolved]"');
  expect(csv).toContain('"[unresolved]","' + latex + '","[unresolved]"');
  expect(compareRequests).toEqual([]);

  // Real OCR results and manual corrections must survive direct insertion
  // even though only three of twelve cells were explicitly confirmed.
  await review.getByRole('button',{name:'Insert Table',exact:true}).click();
  await expect(review.getByText(/Table inserted into Writer/)).toBeVisible();
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const tableBox=page.locator('[data-writer-table-box-root]');
  await expect(tableBox).toHaveCount(1);
  // Exercise the actual document-wide history, not a second table-local stack.
  const undo=page.getByTitle('Undo',{exact:true});
  const redo=page.getByTitle('Redo',{exact:true});
  await expect(undo).toBeEnabled();
  await undo.click({timeout:10000});
  await expect(tableBox).toHaveCount(0);
  await expect(redo).toBeEnabled();
  await redo.click({timeout:10000});
  await expect(tableBox).toHaveCount(1);
  await page.getByRole('tab',{name:'File',exact:true}).click();
  const [saved]=await Promise.all([page.waitForEvent('download'),
    page.getByRole('button',{name:'Download editable copy',exact:true}).click()]);
  const bytes=await readFile(await saved.path());
  const output=await getDocument({data:Uint8Array.from(bytes)}).promise;
  try{
    expect(output.numPages).toBe(1);
    const attachments=await output.getAttachments();
    const attached=attachments?.['pdfhub-project.pdfhub.zip'];
    expect(attached).toBeDefined();
    const zip=await JSZip.loadAsync(attached!.content);
    const elements=JSON.parse(await zip.file('writer-elements.json')!.async('text')) as WriterElementV2[];
    const model=elements.find(e=>e.type==='tableBox')!;
    expect(model).toBeDefined();
    expect(model.tableData?.columns).toHaveLength(3);
    expect(model.tableData?.rows).toHaveLength(4);
    expect(model.tableData?.rows[0].cells[0].text).toBe('');
    expect(model.tableData?.rows[1].cells[1].text).toBe('-9.77');
    expect(model.tableData?.rows[3].cells[1].text).toBe(latex);
    // Independent byte-level oracle for both supported source storage forms.
    // Incremental editable export stores the source as the host PDF prefix.
    const manifest=JSON.parse(await zip.file('manifest.json')!.async('text'));
    const storage=manifest.source.originalPdfStorage;
    let restored:Buffer;
    if(storage){
      expect(storage.kind).toBe('host-pdf-prefix');
      expect(storage.byteLength).toBe(original.length);
      expect(zip.file('original.pdf')).toBeNull();
      restored=bytes.subarray(0,storage.byteLength);
    }else{
      restored=await zip.file('original.pdf')!.async('nodebuffer');
    }
    expect(restored).toEqual(original);
    expect('sha256:' + createHash('sha256').update(restored).digest('hex')).toBe(manifest.source.originalPdfSha256);
  }finally{await output.destroy();}
  const fresh=await browser.newPage();
  try{
    await stubNativeFilePickers(fresh);
    await fresh.goto(page.url());
    const chooser=fresh.waitForEvent('filechooser');
    await fresh.getByRole('button',{name:'Browse Files'}).click();
    await (await chooser).setFiles({name:'table-editable.pdf',mimeType:'application/pdf',buffer:bytes});
    await fresh.getByRole('tab',{name:'Write',exact:true}).click();
    const reopenedTable=fresh.locator('[data-writer-table-box-root]');
    await expect(reopenedTable).toHaveCount(1);
    await reopenedTable.dblclick({position:{x:12,y:12}});
    await expect(fresh.getByText('Opening editor', {exact:true})).toHaveCount(0);
    const properties=fresh.locator('[data-writer-table-properties-dock]');
    await expect(properties).toBeVisible();
    const row = properties.getByRole('combobox',{name:'Row',exact:true});
    const column = properties.getByRole('combobox',{name:'Column',exact:true});
    await row.selectOption({ label: '2' });
    await expect(row).toHaveValue('1');
    await column.selectOption('1');
    await expect(column).toHaveValue('1');
    await expect(row).toHaveValue('1');
    const cell=properties.getByLabel('Selected table cell text');
    await expect(cell).toHaveValue('-9.77');
    await cell.fill('-9.78');
    await expect(reopenedTable.getByText('-9.78', {exact:true})).toBeVisible();
    await cell.press('Escape');
    await expect(reopenedTable.getByText('-9.77', {exact:true})).toBeVisible();
    await cell.fill('-9.78');
    await cell.blur();
    await fresh.getByRole('tab',{name:'File',exact:true}).click();
    const [second]=await Promise.all([fresh.waitForEvent('download'),
      fresh.getByRole('button',{name:'Download editable copy',exact:true}).click()]);
    const again=await readFile(await second.path());
    const secondPdf=await getDocument({data:Uint8Array.from(again)}).promise;
    try{
      const attachments=await secondPdf.getAttachments();
      const zip=await JSZip.loadAsync(attachments!['pdfhub-project.pdfhub.zip'].content);
      const elements=JSON.parse(await zip.file('writer-elements.json')!.async('text')) as WriterElementV2[];
      const model=elements.find(e=>e.type==='tableBox')!;
      expect(model.tableData?.rows[1].cells[1].text).toBe('-9.78');
      expect(model.tableData?.rows[3].cells[1].text).toBe(latex);
      const manifest=JSON.parse(await zip.file('manifest.json')!.async('text'));
      const source=manifest.source.originalPdfStorage
        ? again.subarray(0,manifest.source.originalPdfStorage.byteLength)
        : await zip.file('original.pdf')!.async('nodebuffer');
      expect(source).toEqual(original);
      expect('sha256:' + createHash('sha256').update(source).digest('hex')).toBe(manifest.source.originalPdfSha256);
    }finally{await secondPdf.destroy();}
  }finally{await fresh.close();}
});
