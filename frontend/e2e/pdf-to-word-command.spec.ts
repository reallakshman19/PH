import {test,expect} from '@playwright/test';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import JSZip from 'jszip';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {createHash} from 'node:crypto';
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
 expect(xml.match(/<w:br\s+w:type="page"\s*\/>|<w:pageBreakBefore\s*\/>/g)).toHaveLength(1);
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

test('native source uses both commands and both modes with actual paired receipt bytes',async({page},info)=>{
 test.setTimeout(150000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
 for(let i=0;i<2;i++)pdf.addPage([600,720]).drawText('SOURCE CONTROL '+(i+1),{x:55,y:610,size:18,font});
 const bytes=Buffer.from(await pdf.save()),sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'receipt-native.pdf',mimeType:'application/pdf',buffer:bytes});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByTestId('run-ocr-button').click();
 await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:90000});
 const layout=page.getByLabel('Preserve source page sizes'),receipt=page.getByLabel('Download export receipt (JSON)');
 await receipt.check();
 const ids=new Set<string>();
 for(const physical of [false,true]){
  await layout.setChecked(physical);
  for(const entry of ['ocr-download','file-convert'] as const){
   const downloads:import('@playwright/test').Download[]=[];
   const collect=(d:import('@playwright/test').Download)=>downloads.push(d);
   page.on('download',collect);
   try{
    if(entry==='file-convert'){await page.getByRole('tab',{name:'File',exact:true}).click();await page.getByRole('button',{name:'Convert PDF to Word',exact:true}).click();}
    else await page.getByTestId('ocr-export-docx-btn').click();
    await expect.poll(()=>downloads.length,{timeout:60000}).toBe(2);
    const docx=await readFile(await downloads.find(d=>d.suggestedFilename().endsWith('.docx'))!.path());
    const raw=await readFile(await downloads.find(d=>d.suggestedFilename().endsWith('.json'))!.path());
    const result=JSON.parse(raw.toString('utf8')),xml=await(await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(result).toMatchObject({schemaVersion:2,entryPoint:entry,settings:{layout:physical?'source-geometry':'editable-flow'},sourcePageCount:2});
    expect(result.loadedSourceSha256.replace(/^sha256:/,'')).toBe(sha(bytes));
    expect(result.outputSha256.replace(/^sha256:/,'')).toBe(sha(docx));
    expect(result.readingProjectionSha256).toBeTruthy();expect(result.revisionId).toBeTruthy();expect(result.exportRunId).toBeTruthy();
    expect(ids.has(result.exportRunId)).toBe(false);ids.add(result.exportRunId);
    expect(xml).toContain('SOURCE CONTROL 1');expect(xml).toContain('SOURCE CONTROL 2');
    if(physical)expect(xml).toContain('w:w="12000" w:h="14400"');
    await writeFile(info.outputPath(entry+'-'+physical+'.docx'),docx);
    await writeFile(info.outputPath(entry+'-'+physical+'-receipt.json'),raw);
   }finally{page.off('download',collect);}
  }
 }
 expect(ids.size).toBe(4);
});
