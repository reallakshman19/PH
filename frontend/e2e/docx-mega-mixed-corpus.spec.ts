import { test,expect } from '@playwright/test';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
const labels=['VALVE','PUMP','FLANGE','SLEEVE','ACTUATOR','GASKET'];
test('six real mixed sheets retain per-page native and raster readings in editable Word',async({page})=>{
 test.setTimeout(240000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.HelveticaBold);
 for(const [i,label] of labels.entries()){
  const encoded=await page.evaluate(label=>{
   const c=document.createElement('canvas');c.width=900;c.height=250;
   const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,900,250);
   ctx.font='bold 90px Arial';ctx.fillStyle='black';ctx.fillText(label,55,150);
   return c.toDataURL().split(',')[1];
  },label);
  const sheet=pdf.addPage([600,720]);
  sheet.drawText('NATIVE CONTROL '+(i+1),{font,x:55,y:610,size:16});
  sheet.drawImage(await pdf.embedPng(Buffer.from(encoded,'base64')),{x:55,y:320,width:450,height:125});
 }
 const chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'mixed-six-page-corpus.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByTestId('run-ocr-button').click();
 await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:180000});
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-export-docx-btn').click()]);
 const zip=await JSZip.loadAsync(await readFile(await download.path()));
 const xml=await zip.file('word/document.xml')!.async('string');
 for(const [i,label] of labels.entries()){
  expect(xml).toContain('NATIVE CONTROL '+(i+1));expect(xml).toContain(label);
 }
 await page.getByRole('tab',{name:'Write'}).click();
 const [project]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
 const archive=await JSZip.loadAsync(await readFile(await project.path()));
 const result=JSON.parse(await archive.file('ocr/result.json')!.async('string'));
 expect(result.pages).toHaveLength(6);
 for(const [i,label] of labels.entries()){
  const p=result.pages.find((p:{pageIndex:number})=>p.pageIndex===i);
  expect(p.pageType).toBe('mixed');
  const text=p.words.map((w:{text:string})=>w.text).join(' ');
  expect(text).toContain(label);
  for(const other of labels.filter(v=>v!==label))expect(text).not.toContain(other);
 }
});
