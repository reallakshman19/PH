import { expect,test,type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({viewport:{width:1440,height:950}});

async function fileFrom(page:Page,action:()=>Promise<unknown>) {
  const [file]=await Promise.all([page.waitForEvent('download'),action()]);
  return readFile(await file.path());
}

test('production OCR excludes Mock and neutralizes archived demo results without blocking project save', async({page})=>{
  test.setTimeout(120000);
  await stubNativeFilePickers(page);
  await page.goto('./');
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1300;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='#fff';ctx.fillRect(0,0,1000,1300);
    ctx.fillStyle='#000';ctx.font='bold 52px Arial';ctx.fillText('ACTUAL SOURCE: PUMP 274',65,195);
    return canvas.toDataURL().split(',')[1];
  });
  const pdf=await PDFDocument.create();
  const sheet=pdf.addPage([500,650]);
  sheet.drawImage(await pdf.embedPng(Buffer.from(png,'base64')),{x:0,y:0,width:500,height:650});
  const original=Buffer.from(await pdf.save());
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'production-ocr-scan.pdf',mimeType:'application/pdf',buffer:original});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  const panel=page.getByTestId('ocr-panel');
  await panel.getByTestId('ocr-run-advanced-settings').getByText('Advanced OCR settings', { exact: true }).click();
  const picker=panel.getByTestId('ocr-engine-select');
  await expect(picker.locator('option')).toHaveText(['Tesseract.js OCR']);
  await expect(picker).toHaveValue('tesseract-js');
  await panel.getByTestId('run-ocr-button').click();
  await expect(panel.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:80000});
  await panel.getByTestId('ocr-searchable-pdf-export-button').click();
  const searchable=await fileFrom(page,()=>panel.getByTestId('ocr-searchable-pdf-download-button').click());
  const reopened=await getDocument({data:new Uint8Array(searchable)}).promise;
  try {
    const extracted=(await (await reopened.getPage(1)).getTextContent()).items
      .map(item=>'str'in item?item.str:'').join(' ').replace(/\s+/g,' ');
    expect(extracted).toMatch(/ACTUAL SOURCE:\s+PUMP\s+274/);
    expect(extracted).not.toContain('Writer OCR Demo');
  } finally { await reopened.destroy(); }

  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const project=await fileFrom(page,()=>page.getByRole('button',{name:'Save Project',exact:true}).click());
  const zip=await JSZip.loadAsync(project);
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(original);
  const recorded=JSON.parse(await zip.file('ocr/result.json')!.async('text'));
  expect(recorded.engineId).not.toBe('mock');
  const stale={...recorded,engineId:'mock',diagnostics:[{code:'MOCK_ENGINE_USED',level:'info',message:'legacy test data'}]};
  zip.file('ocr/result.json',JSON.stringify(stale));
  const contaminated=await zip.generateAsync({type:'nodebuffer'});
  await page.getByLabel('Import editable Writer project or PDF')
    .setInputFiles({ name:'old-mock-project.pdfhub.zip',mimeType:'application/zip',buffer:contaminated });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  await expect(panel.getByRole('status').filter({hasText:'This project contains test OCR text'})).toBeVisible();
  await expect(panel.getByTestId('ocr-searchable-pdf-export-button')).toHaveCount(0);
  await expect(panel.getByRole('button',{name:'Send Document to Writer V2'})).toHaveCount(0);
  await expect(panel.getByRole('button',{name:'Copy',exact:true})).toHaveCount(0);

  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const safeProject=await fileFrom(page,()=>page.getByRole('button',{name:'Save Project',exact:true}).click());
  const safeZip=await JSZip.loadAsync(safeProject);
  expect(await safeZip.file('original.pdf')!.async('nodebuffer')).toEqual(original);
  const safeResult=safeZip.file('ocr/result.json');
  if(safeResult)expect(JSON.parse(await safeResult.async('text'))).toBeNull();
});
