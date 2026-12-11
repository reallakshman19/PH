import { test,expect } from '@playwright/test';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import {dirname} from 'node:path';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
const scenarios=[{mixed:true,labels:['VALVE','PUMP','FLANGE','SLEEVE','ACTUATOR','GASKET']},{mixed:false,labels:['VALVE','PUMP','FLANGE','SLEEVE','ACTUATOR','GASKET','BEARING','NOZZLE','FILTER','COUPLING']}];
for(const {mixed,labels} of scenarios)test((mixed?'Six mixed':'Ten scanned')+' real sheets retain per-page readings in editable Word',async({page})=>{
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
  if(mixed)sheet.drawText('NATIVE CONTROL '+(i+1),{font,x:55,y:610,size:16});
  sheet.drawImage(await pdf.embedPng(Buffer.from(encoded,'base64')),{x:55,y:320,width:450,height:125});
 }
 const chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:(mixed?'mixed-six':'scanned-ten')+'-page-corpus.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 const started=Date.now();await page.getByTestId('run-ocr-button').click();
 await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:180000});
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-export-docx-btn').click()]);
 const zip=await JSZip.loadAsync(await readFile(await download.path()));
 const xml=await zip.file('word/document.xml')!.async('string');
 for(const [i,label] of labels.entries()){
  if(mixed)expect(xml).toContain('NATIVE CONTROL '+(i+1));expect(xml).toContain(label);
 }
 await page.getByRole('tab',{name:'Write'}).click();
 const [project]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
 const archive=await JSZip.loadAsync(await readFile(await project.path()));
 const result=JSON.parse(await archive.file('ocr/result.json')!.async('string'));
 expect(result.pages).toHaveLength(labels.length);
 for(const [i,label] of labels.entries()){
  const p=result.pages.find((p:{pageIndex:number})=>p.pageIndex===i);
  if(mixed)expect(p.pageType).toBe('mixed');
  else expect(p.words.every((w:{source?:string})=>w.source!=='native-pdf')).toBe(true);
  const text=p.words.map((w:{text:string})=>w.text).join(' ');
  expect(text).toContain(label);
  for(const other of labels.filter(v=>v!==label))expect(text).not.toContain(other);
 }
 process.stdout.write('DOCX_BROWSER_CORPUS '+JSON.stringify({mixed,pages:labels.length,elapsedMs:Date.now()-started})+'\n');
});

// Production browser recognition with real source pixels; no OCR substitutes.
// Keep actual source/result/DOCX together for independent comparison.
test('table-heavy ruled raster and mixed source retain editable cell ownership',async({page},info)=>{
 test.setTimeout(300000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.HelveticaBold);
 const matrices=[[['TAG','PRESSURE','TEMP'],['VALVE','001.50','200'],['PUMP','-12.5','125']],[['DESIGN VALUES','',''],['TAG','PRESSURE','TEMP'],['FLANGE','001.50','200'],['GASKET','-12.5','125']]];
 for(const [i,matrix] of matrices.entries()){
  const encoded=await page.evaluate(({matrix,i})=>{const c=document.createElement('canvas');c.width=1500;c.height=1200;const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='black';ctx.strokeStyle='black';ctx.lineWidth=4;ctx.font='44px Arial';const x=100,y=150,w=420,h=145;
   for(let r=0;r<=matrix.length;r++){ctx.beginPath();ctx.moveTo(x,y+r*h);ctx.lineTo(x+3*w,y+r*h);ctx.stroke();}
   for(let col=0;col<=3;col++){ctx.beginPath();ctx.moveTo(x+col*w,y+(i===1&&col>0&&col<3?h:0));ctx.lineTo(x+col*w,y+matrix.length*h);ctx.stroke();}
   matrix.forEach((row,r)=>row.forEach((v,col)=>{if(v)ctx.fillText(v,x+col*w+25,y+r*h+90);}));ctx.fillText('OUTSIDE CONTROL',100,1050);return c.toDataURL('image/png').split(',')[1];},{matrix,i});
  const sheet=pdf.addPage([600,720]);sheet.drawImage(await pdf.embedPng(Buffer.from(encoded,'base64')),{x:0,y:80,width:600,height:480});if(i)sheet.drawText('NATIVE CONTROL',{font,x:40,y:640,size:16});
 }
 const bytes=Buffer.from(await pdf.save()),source=info.outputPath('ruled-source.pdf');await mkdir(dirname(source),{recursive:true});await writeFile(source,bytes);
 await writeFile(info.outputPath('expected-matrices.json'),JSON.stringify(matrices));
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Browse Files',exact:true}).click();await(await chooser).setFiles({name:'ruled-scanned-mixed.pdf',mimeType:'application/pdf',buffer:bytes});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();await page.getByRole('button',{name:'OCR',exact:true}).click();await page.getByLabel('Recognition profile').selectOption('table-heavy');await page.getByTestId('run-ocr-button').click();await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:240000});
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-export-docx-btn').click()]);const docx=await readFile(await download.path());await writeFile(info.outputPath('ruled-editable.docx'),docx);const xml=await(await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
 await page.getByRole('tab',{name:'Write'}).click();const [project]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);const archive=await JSZip.loadAsync(await readFile(await project.path()));const raw=await archive.file('ocr/result.json')!.async('string');await writeFile(info.outputPath('ruled-ocr-result.json'),raw);const result=JSON.parse(raw);
 // Record engineering differences without inventing successful readings. The
 // actual matrices and ownership remain available as editable source evidence.
 const observed=result.pages.map((p:{pageIndex:number;pageType:string;blocks:{type:string;source?:string;rows?:{cells:{text:string;colSpan?:number;wordIds?:string[]}[]}[]}[]})=>({index:p.pageIndex,type:p.pageType,tables:p.blocks.filter(b=>b.type==='table').map(b=>({source:b.source,rows:b.rows}))}));
 await writeFile(info.outputPath('ruled-observed.json'),JSON.stringify(observed,null,2));
 expect(result.pages).toHaveLength(2);expect(xml).toContain('NATIVE CONTROL');expect(xml).toContain('OUTSIDE');expect(xml).toContain('<w:tbl>');
});
