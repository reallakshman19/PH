import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { test,expect } from '@playwright/test';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('Chart to Table: actual PDF crop, calibration, editable output and region persistence',async({page,browser})=>{
 test.setTimeout(120_000);
 const pdf=await PDFDocument.create(),p=pdf.addPage([600,440]),font=await pdf.embedFont(StandardFonts.Helvetica);
 p.drawText('Chart fixture',{x:80,y:400,font,size:15});
 p.drawLine({start:{x:80,y:70},end:{x:520,y:70},color:rgb(0,0,0),thickness:1});
 p.drawLine({start:{x:80,y:70},end:{x:80,y:370},color:rgb(0,0,0),thickness:1});
 p.drawLine({start:{x:80,y:70},end:{x:520,y:370},color:rgb(.08,.32,.8),thickness:2});
 // Keep the browser light, then switch the app to dark independently.
 await page.emulateMedia({ colorScheme: 'light' });
 await stubNativeFilePickers(page);await page.goto('./');
 const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
 await picker.setFiles({name:'chart-benchmark.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
 await expect(page.locator('[data-page="1"] canvas')).toBeVisible({timeout:20000});
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByRole('tab',{name:'Annotate'}).click();
 await page.getByRole('button',{name:'More',exact:true}).click();
 await page.getByRole('menuitem',{name:/OCR Area/}).click();
 const capture=page.getByTestId('writer-overlay-capture').first();
 await expect(capture).toBeVisible();const b=await capture.boundingBox();if(!b)throw Error('No PDF capture box');
 await page.mouse.move(b.x+b.width*.08,b.y+b.height*.08);await page.mouse.down();
 await page.mouse.move(b.x+b.width*.92,b.y+b.height*.92,{steps:8});await page.mouse.up();
 await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
 await page.getByTestId('ocr-region-select').first().click();
 await page.getByRole('button',{name:'Chart to Table',exact:true}).filter({visible:true}).first().click();
 const panel=page.getByTestId('chart-to-table-workspace').filter({visible:true}).first();
 await expect(panel).toBeVisible();await expect(panel.getByAltText('Original chart crop')).toBeVisible({timeout:20000});
 await panel.getByRole('button',{name:'Find native curves',exact:true}).click();
 const pathSelect=panel.getByRole('combobox',{name:'Select curve',exact:true});
 await expect(pathSelect).toBeVisible();
 const pathOption=pathSelect.locator('option').nth(1);
 await expect(pathOption).toHaveText(/^Vector .* segments/);
 const themeToggle=page.getByTestId('theme-toggle');
 await expect(pathSelect).toHaveCSS('color-scheme','light');
 await expect(pathOption).toHaveCSS('background-color','rgb(255, 255, 255)');
 await themeToggle.click();
 await expect(pathSelect).toHaveCSS('color-scheme','dark');
 await expect(pathSelect).toHaveCSS('background-color','rgb(2, 8, 23)');
 await expect(pathOption).toHaveCSS('background-color','rgb(2, 8, 23)');
 await expect(pathOption).toHaveCSS('color','rgb(248, 250, 252)');
 const pathValue=await pathOption.getAttribute('value');
 expect(pathValue).toBeTruthy();
 // Keep native keyboard selection working when the app supplies the colors.
 await pathSelect.focus();
 await pathSelect.press('ArrowDown');
 await expect(pathSelect).toHaveValue(pathValue!);
 await pathSelect.selectOption('');
 await themeToggle.click();
 await expect(pathSelect).toHaveCSS('color-scheme','light');
 await expect(pathOption).toHaveCSS('background-color','rgb(255, 255, 255)');
 const svg=panel.locator('svg[aria-label="Chart point selection"]');
 async function pick(x:number,y:number){await svg.scrollIntoViewIfNeeded();const size=await svg.boundingBox();if(!size)throw Error('No chart crop');await svg.click({position:{x:x*size.width,y:y*size.height}});}
 for(const [button,x,y,label,value] of [['Pick X1',.2,.8,'X anchor 1 value','0'],['Pick X2',.8,.8,'X anchor 2 value','100'],['Pick Y1',.2,.8,'Y anchor 1 value','0'],['Pick Y2',.2,.2,'Y anchor 2 value','100']] as const){
  await panel.getByRole('button',{name:button,exact:true}).click();await pick(x,y);await panel.getByLabel(label,{exact:true}).fill(value);
 }
 await panel.getByRole('button',{name:'Add data points',exact:true}).click();await pick(.5,.5);
 const x=panel.getByLabel('X value for point 1',{exact:true}),y=panel.getByLabel('Y value for point 1',{exact:true});
 // Manual pointer selection is quantized to display pixels. Preserve the
 // analytic midpoint check, with a bound derived from the actual display pitch.
 const size=await svg.boundingBox();if(!size)throw Error('No source geometry');
 const tolerance=200/(.6*Math.min(size.width,size.height));
 expect(Math.abs(Number(await x.inputValue())-50)).toBeLessThanOrEqual(tolerance);
 expect(Math.abs(Number(await y.inputValue())-50)).toBeLessThanOrEqual(tolerance);
 const exactX='1234567890.12345',exactY='0.123456789012345';
 await x.fill(exactX);
 await y.fill(exactY);
 await page.getByRole('button',{name:'Close Chart to Table',exact:true}).filter({visible:true}).first().click();
 await page.getByRole('button',{name:'Chart to Table',exact:true}).filter({visible:true}).first().click();
 await expect(panel.getByLabel('Y value for point 1',{exact:true})).toHaveValue(exactY);
 const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'CSV',exact:true}).click()]);
 expect(download.suggestedFilename()).toMatch(/\.csv$/);
 expect(await readFile(await download.path(),'utf8')).toContain(exactX+','+exactY);
 const [excel]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Excel',exact:true}).click()]);
 const workbook=await JSZip.loadAsync(await readFile(await excel.path()));
 const sheet=await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
 expect(sheet).toContain('<c r="B2"><v>'+exactX+'</v></c>');
 expect(sheet).toContain('<c r="C2"><v>'+exactY+'</v></c>');
 await panel.getByRole('button',{name:'Insert into Writer',exact:true}).click();
 await expect(page.getByTestId('ocr-writer-connected-summary')).toHaveAttribute('data-status','success',{timeout:20000});

 await page.getByRole('tab',{name:'Write'}).click();
 const [project]=await Promise.all([page.waitForEvent('download',{timeout:25000}),page.getByRole('button',{name:'Save Project'}).click()]);
 const stream=await project.createReadStream();if(!stream)throw Error('Missing project archive');
 const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));
 const bytes=Buffer.concat(chunks),zip=await JSZip.loadAsync(bytes);
 const entry=zip.file('ocr/regions.json');expect(entry).not.toBeNull();
 const regions=JSON.parse(await entry!.async('text'));
 const elements=JSON.parse(await zip.file('writer-elements.json')!.async('text')) as import('../src/core/writer-v2/types').WriterElementV2[];
 const tables=elements.filter(e=>e.id.startsWith('chart-table-'));
 expect(tables).toHaveLength(1);
 expect(tables[0].tableData?.rows[0].cells.map(c=>c.text).slice(1,3)).toEqual([exactX,exactY]);
 expect(regions).toHaveLength(1);expect(regions[0].chartDraft.samples[0].overrideX).toBe(exactX);expect(regions[0].chartDraft.samples[0].overrideY).toBe(exactY);
 const fresh=await browser.newContext();
 try{
  const restored=await fresh.newPage();await stubNativeFilePickers(restored);await restored.goto('./');
  await restored.getByRole('tab',{name:'Write'}).click();
  await restored.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'chart-project.pdfhub.zip',mimeType:'application/zip',buffer:bytes});
  await expect(restored.locator('[data-page="1"] canvas')).toBeVisible({timeout:20000});
  await restored.getByRole('button',{name:'OCR',exact:true}).click();
  // Restoring a project does not restore the OCR scope toggle. The region
  // exists in the mounted but hidden area workspace until Read areas is chosen.
  await restored.getByRole('button',{name:'Read areas',exact:true}).click({timeout:15000});
  const regionRow=restored.getByTestId('ocr-region-row').filter({visible:true});
  await expect(regionRow).toHaveCount(1,{timeout:15000});
  await regionRow.getByTestId('ocr-region-select').click({timeout:15000});
  await restored.getByRole('button',{name:'Chart to Table',exact:true}).filter({visible:true}).first().click();
  const panel=restored.getByTestId('chart-to-table-workspace').filter({visible:true}).first();
  await expect(panel.getByLabel('Y value for point 1',{exact:true})).toHaveValue(exactY);
  await expect(panel.getByLabel('X anchor 2 value',{exact:true})).toHaveValue('100');
 }finally{await fresh.close().catch(()=>undefined);}

});
