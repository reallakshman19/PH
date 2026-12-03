import { expect,test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('OCR Current stays selected on navigation and the run keeps its exact submitted target', async({page})=>{
  test.setTimeout(120_000);
  await page.setViewportSize({width:1480,height:1050});
  await stubNativeFilePickers(page);
  await page.goto('./');
  const doc=await PDFDocument.create();
  doc.addPage([500,600]).drawText('ORIGINAL NATIVE PAGE ONE');
  for(const label of ['SCAN BRAVO 274','SCAN CHARLIE 539']) {
    const png=await page.evaluate((text)=>{
      const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1200;
      const ctx=canvas.getContext('2d')!;
      ctx.fillStyle='#fff';ctx.fillRect(0,0,1000,1200);
      ctx.font='bold 52px Arial';ctx.fillStyle='#000';ctx.fillText(text,90,224);
      return canvas.toDataURL('image/png').split(',')[1];
    },label);
    doc.addPage([500,600]).drawImage(await doc.embedPng(Buffer.from(png,'base64')),{x:0,y:0,width:500,height:600});
  }
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'verified-ocr-target.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  const ocr=page.getByRole('button',{name:'OCR',exact:true});
  await ocr.click();
  const scope=page.getByTestId('ocr-page-scope');
  const run=page.getByTestId('run-ocr-button');
  await expect(run).toHaveText('Recognize all 3 pages');
  await scope.locator('label',{hasText:'Current'}).click();
  await expect(run).toHaveText('Recognize page 1');
  const nav=page.locator('input[inputmode="numeric"][aria-label^="Page "]').first();
  const navigate=async(n:number)=>{await nav.fill(String(n));await nav.press('Enter');};
  await navigate(2);
  await expect(scope.getByRole('radio',{name:'Current Page 2'})).toBeChecked();
  await expect(run).toHaveText('Recognize page 2');

  await page.getByRole('button',{name:'Pages',exact:true}).click();
  await ocr.click();
  await expect(scope.getByRole('radio',{name:'Current Page 2'})).toBeChecked();
  await expect(run).toHaveText('Recognize page 2');

  // Hold the first language download so the run stays active while the view changes.
  let release=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route(/eng\.traineddata(?:\.gz)?(?:\?|$)/,async route=>{
    await held;
    await route.continue();
  });
  const status=page.getByTestId('ocr-run-status');
  try {
    await run.click();
    await expect(status).toContainText('Recognizing page 2:');
    await navigate(3);
    await expect(scope.getByRole('radio',{name:'Current Page 3'})).toBeChecked();
    await expect(status).toContainText('Recognizing page 2:');
  } finally { release(); }
  await expect(status).toContainText('OCR complete. Last run: page 2.',{timeout:80_000});
  await expect(run).toHaveText('Recognize page 3');

  const search = page.getByRole('textbox', {name: 'Search OCR text'});
  await expect(search).toHaveCount(1);
  await search.fill('BRAVO');
  await expect(page.getByTestId('ocr-search-match')).toContainText('Page 2');
  await search.press('Escape');
  await expect(page.getByTestId('ocr-search-match')).toHaveCount(0);

  await page.getByTestId('ocr-searchable-pdf-export-button').click();
  const receipt = page.getByTestId('ocr-searchable-pdf-message');
  await expect(receipt).toContainText('All 3 pages are included.');
  await expect(receipt).toContainText('OCR text added: 2.');
  await expect(receipt).toContainText('Outside the OCR request: 1, 3.');

  const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-searchable-pdf-download-button').click()]);
  const output=await getDocument({data:new Uint8Array(await readFile(await download.path()))}).promise;
  try {
    const text=async(n:number)=>(await (await output.getPage(n)).getTextContent()).items
      .map(item=>'str'in item?item.str:'').join(' ').replace(/\s+/g,' ');
    expect(output.numPages).toBe(3);
    expect(await text(1)).toContain('ORIGINAL NATIVE PAGE ONE');
    expect(await text(2)).toMatch(/SCAN\s+BRAVO\s+274/);
    expect(await text(3)).toBe('');
  } finally {await output.destroy();}
});
