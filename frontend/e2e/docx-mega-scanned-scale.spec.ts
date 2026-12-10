import {test,expect} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import JSZip from 'jszip';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {chromiumMemoryEvidence} from './fixtures/chromiumMemoryEvidence';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

/** Real generated raster PDFs. Deliberately no native text, model fixtures,
 * mocked recognition, performance admission threshold or private inputs.
 * Renderer heap is sampled via CDP and is not OCR worker/process memory. */
const dense=process.env.DOCX_SCAN_DENSE==='1';
const sourceRows=(i:number)=>Array.from({length:12},(_,r)=>['TAG '+(100000+i*12+r),'LOAD '+(120+r),'TEMP '+(200+r),'kPa']);
const sourceText=(i:number)=>sourceRows(i).map(r=>r.join(' ')).join(' ');
const words=(text:string)=>text.trim().split(/\s+/u).filter(Boolean).sort();
for(const count of dense?[10,158,500]:[158,500])test((dense?'dense ':'')+'scanned engineering document '+count+' pages',async({page,browser},info)=>{
 test.setTimeout(25*60_000);
 await stubNativeFilePickers(page);await page.goto('./');
 const pdf=await PDFDocument.create();
 const markers=Array.from({length:count},(_,i)=>'LOAD '+(1000+i));
 // Bounded generation batches avoid a giant browser-to-runner image array.
 for(let start=0;start<count;start+=16){
  const batch=markers.slice(start,start+16);
  const sheets=batch.map((label,i)=>({label,rows:sourceRows(start+i)}));
  const images=await page.evaluate(({sheets,dense})=>sheets.map(({label,rows})=>{
   const c=document.createElement('canvas');c.width=dense?1200:850;c.height=dense?1440:240;
   const ctx=c.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
   ctx.fillStyle='black';
   if(dense){ctx.font='36px Arial';rows.forEach((row,i)=>row.forEach((value,col)=>ctx.fillText(value,[40,385,660,980][col],100+i*100)));}
   else {ctx.font='bold 92px Arial';ctx.fillText(label,40,150);}
   return c.toDataURL('image/png').split(',')[1];
  }),{sheets,dense});
  for(const image of images){
   const sheet=pdf.addPage([600,720]);
   sheet.drawImage(await pdf.embedPng(Buffer.from(image,'base64')),dense?{x:0,y:0,width:600,height:720}:{x:50,y:400,width:425,height:120});
  }
 }
 const bytes=await pdf.save(),path=info.outputPath('source.pdf');
 await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
 if(dense)await writeFile(info.outputPath('expected.json'),JSON.stringify(Array.from({length:count},(_,i)=>sourceRows(i))));
 const chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Browse Files',exact:true}).click();
 await(await chooser).setFiles({name:'scan-'+count+'.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 const cdp=await page.context().newCDPSession(page),samples:{elapsedMs:number;usedSize:number;totalSize:number}[]=[];
 const start=Date.now();let sampling=false;
 const processMemory=await chromiumMemoryEvidence(browser,start).catch(()=>undefined);
 await processMemory?.sample();
 const sample=async()=>{if(sampling)return;sampling=true;try{const heap=await cdp.send('Runtime.getHeapUsage');samples.push({elapsedMs:Date.now()-start,usedSize:heap.usedSize,totalSize:heap.totalSize});}finally{sampling=false;}};
 await sample();
 const timer=setInterval(()=>{void sample().catch(()=>undefined);},5000);
 const processTimer=setInterval(()=>{void processMemory?.sample();},15000);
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
  await sample();await processMemory?.sample();
  const processSamples=processMemory?.samples??[];
  const peak=(key:'aggregatePssBytes'|'aggregateRssBytes')=>{const values=processSamples.flatMap(s=>s[key]===undefined?[]:[s[key]!]);return values.length?Math.max(...values):undefined;};
  const measurement={pages:count,dense,expectedEngineeringRows:dense?count*12:count,recognitionMs,publicationMs,totalMs:Date.now()-start,sourceBytes:bytes.length,docxBytes:docx.length,rendererHeapSamples:samples,peakSampledRendererHeap:Math.max(...samples.map(s=>s.usedSize)),processSamples,peakChromiumPssBytes:peak('aggregatePssBytes'),peakChromiumRssBytes:peak('aggregateRssBytes'),peakWorkerTargets:processSamples.length?Math.max(...processSamples.map(s=>s.workerTargets)):undefined};
  await writeFile(info.outputPath('measurement.json'),JSON.stringify(measurement,null,2));
  process.stdout.write('DOCX_SCANNED_SCALE '+JSON.stringify({...measurement,rendererHeapSamples:samples.length,processSamples:processSamples.length})+'\n');
  expect(result.pages).toHaveLength(count);
  const byPage=new Map<number,{words:{text:string;source?:string}[]}>(result.pages.map((p:{pageIndex:number;words:{text:string;source?:string}[]})=>[p.pageIndex,p]));
  for(const [i,marker] of markers.entries()){
   const source=byPage.get(i);expect(source).toBeDefined();
   expect(source!.words.every(w=>w.source!=='native-pdf')).toBe(true);
   const actual=source!.words.map(w=>w.text).join(' ').trim();
   if(dense)expect(words(actual)).toEqual(words(sourceText(i)));else expect(actual).toBe(marker);
  }
  if(dense){
   const pages=xml.split(/<w:br\s+w:type="page"\s*\/>/g);expect(pages).toHaveLength(count);
   for(const [i,body] of pages.entries()){
    // Compare all expected readings with multiplicities; an arbitrary
    // concatenation of source pages or lost duplicate readings cannot pass.
    const actual=[...body.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m=>m[1]).join(' ');
    expect(words(actual)).toEqual(words(sourceText(i)));
   }
  }else expect(xml.match(/LOAD \d{4}/g)).toEqual(markers);
  expect(xml.match(/<w:br\s+w:type="page"\s*\/>/g)).toHaveLength(count-1);
 }finally{clearInterval(timer);clearInterval(processTimer);await processMemory?.close();await cdp.detach().catch(()=>undefined);}
});
