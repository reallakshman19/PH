import {test,expect} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import JSZip from 'jszip';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

/** Real generated raster PDFs. Deliberately no native text, model fixtures,
 * mocked recognition, performance admission threshold or private inputs.
 * Renderer heap is sampled via CDP and is not OCR worker/process memory. */
for(const count of [158,500])test('scanned engineering document '+count+' pages',async({page},info)=>{
 test.setTimeout(25*60_000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create();
 const markers=Array.from({length:count},(_,i)=>'LOAD '+(1000+i));
 // Bounded generation batches avoid a giant browser-to-runner image array.
 for(let start=0;start<count;start+=16){
  const batch=markers.slice(start,start+16);
  const images=await page.evaluate(labels=>labels.map(label=>{
   const c=document.createElement('canvas');c.width=850;c.height=240;
   const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
   ctx.fillStyle='black';ctx.font='bold 92px Arial';ctx.fillText(label,40,150);
   return c.toDataURL('image/png').split(',')[1];
  }),batch);
  for(const image of images){
   const sheet=pdf.addPage([600,720]);
   sheet.drawImage(await pdf.embedPng(Buffer.from(image,'base64')),{x:50,y:400,width:425,height:120});
  }
 }
 const bytes=await pdf.save(),path=info.outputPath('source.pdf');
 await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
 const chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'scan-'+count+'.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 const cdp=await page.context().newCDPSession(page),samples:{elapsedMs:number;usedSize:number;totalSize:number}[]=[];
 const start=Date.now();let sampling=false;
 const sample=async()=>{if(sampling)return;sampling=true;try{const heap=await cdp.send('Runtime.getHeapUsage');samples.push({elapsedMs:Date.now()-start,usedSize:heap.usedSize,totalSize:heap.totalSize});}finally{sampling=false;}};
 await sample();
 const timer=setInterval(()=>{void sample().catch(()=>undefined);},5000);
 try{
  await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:20*60_000});
  const recognitionMs=Date.now()-start;
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:5*60_000}),page.getByTestId('ocr-export-docx-btn').click()]);
  const docx=await readFile(await download.path()),zip=await JSZip.loadAsync(docx);
  const xml=await zip.file('word/document.xml')!.async('string'),publicationMs=Date.now()-start;
  await writeFile(info.outputPath('editable.docx'),docx);
  await page.getByRole('tab',{name:'Write'}).click();
  const [project]=await Promise.all([page.waitForEvent('download',{timeout:5*60_000}),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const archive=await JSZip.loadAsync(await readFile(await project.path()));
  const raw=await archive.file('ocr/result.json')!.async('string'),result=JSON.parse(raw);
  await writeFile(info.outputPath('ocr-result.json'),raw);
  await sample();
  const measurement={pages:count,recognitionMs,publicationMs,totalMs:Date.now()-start,sourceBytes:bytes.length,docxBytes:docx.length,rendererHeapSamples:samples,peakSampledRendererHeap:Math.max(...samples.map(s=>s.usedSize))};
  await writeFile(info.outputPath('measurement.json'),JSON.stringify(measurement,null,2));
  process.stdout.write('DOCX_SCANNED_SCALE '+JSON.stringify({...measurement,rendererHeapSamples:samples.length})+'\n');
  expect(result.pages).toHaveLength(count);
  const byPage=new Map<number,{words:{text:string;source?:string}[]}>(result.pages.map((p:{pageIndex:number;words:{text:string;source?:string}[]})=>[p.pageIndex,p]));
  for(const [i,marker] of markers.entries()){
   const source=byPage.get(i);expect(source).toBeDefined();
   expect(source!.words.every(w=>w.source!=='native-pdf')).toBe(true);
   expect(source!.words.map(w=>w.text).join(' ').trim()).toBe(marker);
  }
  expect(xml.match(/LOAD \d{4}/g)).toEqual(markers);
  expect(xml.match(/<w:br\s+w:type="page"\s*\/>/g)).toHaveLength(count-1);
 }finally{clearInterval(timer);await cdp.detach().catch(()=>undefined);}
});
