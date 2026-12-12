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
 const layout=page.getByTestId('ocr-word-layout'),receipt=page.getByLabel('Download export receipt (JSON)');
 await expect(layout.getByRole('radio')).toHaveCount(2);
 await receipt.check();
 const ids=new Set<string>();let projectionDigest:string|undefined,revisionId:string|undefined;
 for(const physical of [false,true]){
  await layout.getByRole('radio',{name:physical?'Source layout':'Natural flow',exact:true}).check();
  await expect(layout.getByRole('radio',{name:physical?'Natural flow':'Source layout',exact:true})).not.toBeChecked();
  for(const entry of ['ocr-download','file-convert'] as const){
   const downloads:import('@playwright/test').Download[]=[];
   const collect=(d:import('@playwright/test').Download)=>downloads.push(d);
   page.on('download',collect);
   try{
    if(entry==='file-convert'){await page.getByRole('tab',{name:'File',exact:true}).click();
     const picker=page.getByTestId('file-word-layout');await expect(picker).toHaveValue(physical?'source-layout':'natural-flow');
     // Both directions share the same state, with no recognition initiated by selection.
     const jobs=await page.getByTestId('ocr-job-row').count();
     await picker.selectOption(physical?'natural-flow':'source-layout');await expect(layout.getByRole('radio',{name:physical?'Natural flow':'Source layout',exact:true})).toBeChecked();
     await picker.selectOption(physical?'source-layout':'natural-flow');await expect(layout.getByRole('radio',{name:physical?'Source layout':'Natural flow',exact:true})).toBeChecked();
     expect(await page.getByTestId('ocr-job-row').count()).toBe(jobs);
     await page.getByRole('button',{name:'Convert PDF to Word',exact:true}).click();}
    else await page.getByTestId('ocr-export-docx-btn').click();
    await expect.poll(()=>downloads.length,{timeout:60000}).toBe(2);
    const docx=await readFile(await downloads.find(d=>d.suggestedFilename().endsWith('.docx'))!.path());
    const raw=await readFile(await downloads.find(d=>d.suggestedFilename().endsWith('.json'))!.path());
    const result=JSON.parse(raw.toString('utf8')),xml=await(await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(result).toMatchObject({schemaVersion:2,entryPoint:entry,settings:{layout:physical?'source-geometry':'editable-flow'},sourcePageCount:2});
    expect(result.loadedSourceSha256.replace(/^sha256:/,'')).toBe(sha(bytes));
    expect(result.outputSha256.replace(/^sha256:/,'')).toBe(sha(docx));
    expect(result.readingProjectionSha256).toBeTruthy();expect(result.revisionId).toBeTruthy();expect(result.exportRunId).toBeTruthy();
    if(process.env.GITHUB_SHA)expect(result.buildSha).toBe(process.env.GITHUB_SHA);
    if(projectionDigest){expect(result.readingProjectionSha256).toBe(projectionDigest);expect(result.revisionId).toBe(revisionId);}else{projectionDigest=result.readingProjectionSha256;revisionId=result.revisionId;}
    expect(ids.has(result.exportRunId)).toBe(false);ids.add(result.exportRunId);
    expect(xml).toContain('SOURCE CONTROL 1');expect(xml).toContain('SOURCE CONTROL 2');
    if(physical)expect(xml).toContain('w:w="12000" w:h="14400"');
    await writeFile(info.outputPath(entry+'-'+physical+'.docx'),docx);
    await writeFile(info.outputPath(entry+'-'+physical+'-receipt.json'),raw);
   }finally{page.off('download',collect);}
  }
 }
 expect(ids.size).toBe(4);
 // A fresh page load must recover the last user choice, not infer a new mode.
 await page.reload();
 const reopen=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await reopen).setFiles({name:'receipt-native.pdf',mimeType:'application/pdf',buffer:bytes});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('tab',{name:'File',exact:true}).click();
 await expect(page.getByTestId('file-word-layout')).toHaveValue('source-layout');
});

test('native Table Review saves, re-edits, reopens and reverts its source correction',async({page,browser})=>{
 test.setTimeout(180000);
 const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),sheet=doc.addPage([600,720]);
 const xs=[60,230,420],ys=[360,420,480,540,600];
 for(const x of xs)sheet.drawLine({start:{x,y:360},end:{x,y:600},thickness:1});
 for(const y of ys)sheet.drawLine({start:{x:60,y},end:{x:420,y},thickness:1});
 const matrix=[['TAG','READING'],['SAMPLE A','-9.77'],['SAMPLE B','12.50'],['SAMPLE C','']];
 for(const [row,values] of matrix.entries())for(const [col,value] of values.entries())if(value)sheet.drawText(value,{font,x:xs[col]+12,y:560-60*row,size:16});
 const bytes=Buffer.from(await doc.save());
 await stubNativeFilePickers(page);await page.goto('./');
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'review-native.pdf',mimeType:'application/pdf',buffer:bytes});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByTestId('run-ocr-button').click();await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:90000});
 const panel=page.getByTestId('ocr-table-review-panel'),cells=panel.getByTestId('ocr-table-cell-input');
 await expect(panel).toBeVisible();await expect.poll(()=>cells.evaluateAll(els=>els.map(el=>(el as HTMLTextAreaElement).value))).toContain('-9.77');
 const index=await cells.evaluateAll(els=>els.findIndex(el=>(el as HTMLTextAreaElement).value==='-9.77'));
 const input=cells.nth(index);
 await input.fill('-9.70');await panel.getByRole('button',{name:'Save corrections',exact:true}).click();
 await expect(panel.getByRole('status')).toContainText('1 source correction(s) saved.');
 await expect(input).toHaveValue('-9.70');
 await input.fill('-9.71');await panel.getByRole('button',{name:'Save corrections',exact:true}).click();
 await expect(panel.getByRole('status')).toContainText('1 source correction(s) saved.');
 await expect(input).toHaveValue('-9.71');
 // Check actual pointer targets inside the narrow production sidebar. A
 // text locator alone cannot distinguish overlapping flex children.
 const actions=panel.getByTestId('ocr-table-review-actions');
 const buttonBounds=await actions.evaluate(el=>Array.from(el.querySelectorAll('button')).map(button=>{const r=button.getBoundingClientRect();const c=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height,containerLeft:c.left,containerRight:c.right};}));
 expect(buttonBounds).toHaveLength(4);
 for(const [i,box] of buttonBounds.entries()){
  expect(box.width).toBeGreaterThan(0);expect(box.height).toBeGreaterThan(0);
  expect(box.x).toBeGreaterThanOrEqual(box.containerLeft-1);expect(box.right).toBeLessThanOrEqual(box.containerRight+1);
  for(const other of buttonBounds.slice(i+1))expect(Math.min(box.right,other.right)-Math.max(box.x,other.x)>0&&Math.min(box.bottom,other.bottom)-Math.max(box.y,other.y)>0).toBe(false);
 }
 await input.fill('-9.99');
 const discard=panel.getByRole('button',{name:'Discard unsaved edits',exact:true});
 await discard.scrollIntoViewIfNeeded();
 expect(await discard.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;})).toBe(true);
 await discard.click();
 await expect(panel.getByRole('status')).toContainText('Unsaved table edits discarded.');
 await expect(input).toHaveValue('-9.71');
 await expect(page.getByTestId('ocr-export-preview')).toContainText('-9.71');
 const save=async(p:import('@playwright/test').Page)=>{
  await p.getByRole('tab',{name:'Write',exact:true}).click();
  const [d]=await Promise.all([p.waitForEvent('download'),p.getByRole('button',{name:'Save Project',exact:true}).click()]);
  return readFile(await d.path());
 };
 const archive=await save(page),zip=await JSZip.loadAsync(archive);
 const corrections=JSON.parse(await zip.file('ocr/corrections.json')!.async('string'));
 expect(corrections).toHaveLength(1);expect(corrections[0]).toMatchObject({originalText:'-9.77',correctedText:'-9.71',targetType:'tableCell'});
 expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(bytes);
 const context=await browser.newContext();
 try{
  const fresh=await context.newPage();await stubNativeFilePickers(fresh);await fresh.goto('./');
  await fresh.getByRole('tab',{name:'Write',exact:true}).click();
  await fresh.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'review-native.pdfhub.zip',mimeType:'application/zip',buffer:archive});
  await expect(fresh.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:30000});
  await fresh.getByRole('button',{name:'OCR',exact:true}).click();
  const reopened=fresh.getByTestId('ocr-table-review-panel'),reopenedCell=reopened.getByTestId('ocr-table-cell-input').nth(index);
  await expect(reopenedCell).toHaveValue('-9.71');
  await reopened.getByRole('button',{name:'Revert saved table corrections',exact:true}).click();
  await expect(reopenedCell).toHaveValue('-9.77');
  const reverted=await JSZip.loadAsync(await save(fresh));
  expect(JSON.parse(await reverted.file('ocr/corrections.json')!.async('string'))).toEqual([]);
  expect(await reverted.file('original.pdf')!.async('nodebuffer')).toEqual(bytes);
 }finally{await context.close();}
});
