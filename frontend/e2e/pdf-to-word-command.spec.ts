import {test,expect} from '@playwright/test';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import JSZip from 'jszip';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';
for(const kind of ['native','scanned','mixed'] as const)test('File converts '+kind+' PDF directly to editable Word',async({page},info)=>{
 test.setTimeout(180000);
 await stubNativeFilePickers(page);await page.goto('./');
 const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica);
 const labels=['VALVE ALPHA','PUMP BETA'];
 const expected:string[]=[];
 for(const [i,label] of labels.entries()){
  const sheet=doc.addPage([600,720]);
  if(kind!=='scanned'){
   const reading='NATIVE CONTROL '+(i+1);
   sheet.drawText(reading,{x:45,y:650,font,size:18});expected.push(reading);
  }
  if(kind==='native'){
   sheet.drawText(label,{x:45,y:580,font,size:22});
  }else{
   const encoded=await page.evaluate(text=>{
    const c=document.createElement('canvas');c.width=900;c.height=240;
    const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle='black';ctx.font='bold 80px Arial';ctx.fillText(text,40,145);
    return c.toDataURL('image/png').split(',')[1];
   },label);
   sheet.drawImage(await doc.embedPng(Buffer.from(encoded,'base64')),{x:45,y:420,width:450,height:120});
  }
  expected.push(label);
 }
 const bytes=await doc.save(),chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:kind+'-command.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('tab',{name:'File',exact:true}).click();
 const command=page.getByRole('button',{name:'Convert PDF to Word',exact:true});
 await expect(command).toBeVisible();
 const [download]=await Promise.all([page.waitForEvent('download',{timeout:150000}),command.click()]);
 expect(download.suggestedFilename()).toBe(kind+'-command.docx');
 const output=await readFile((await download.path())!),zip=await JSZip.loadAsync(output);
 const xml=await zip.file('word/document.xml')!.async('string');
 for(const reading of expected)expect(xml.split(reading)).toHaveLength(2);
 expect(xml).toMatch(/<w:br w:type="page"\s*\/>/);
 await expect(page.getByTestId('pdf-to-word-status')).toContainText('Downloaded Word document (2 source pages)');
 const sourcePath=info.outputPath('source.pdf');await mkdir(dirname(sourcePath),{recursive:true});
 await Promise.all([writeFile(sourcePath,bytes),writeFile(info.outputPath('editable.docx'),output)]);
 // A second command on the same complete revision must not initiate a new
 // recognition job. This also proves the shortcut remains available in File.
 const jobs=await page.getByTestId('ocr-job-row').count();
 const [again]=await Promise.all([page.waitForEvent('download'),command.click()]);
 expect(again.suggestedFilename()).toBe(kind+'-command.docx');
 expect(await page.getByTestId('ocr-job-row').count()).toBe(jobs);
 const reopened=await JSZip.loadAsync(await readFile((await again.path())!));
 expect(await reopened.file('word/document.xml')!.async('string')).toBe(xml);
});
