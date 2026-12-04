import { test,expect,type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile,writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { flangeBenchmarkPng } from './fixtures/chart-benchmark/flangeBenchmarkPng';

const pressureReference=[{start:15000,y:[9250,8200,7150,6150,5100,4050,3000,2000,950]},
  {start:5000,y:[9700,8650,7600,6550,5550,4500,3450,2450,1400,350]},
  {start:0,y:[9050,8000,6950,5950,4900,3850,2850,1800,750]},
  {start:0,y:[7350,6350,5300,4300,3250,2250,1200,200]},
  {start:0,y:[5700,4700,3650,2600,1600,550]}];

test.use({viewport:{width:1440,height:1000}});
test('CT-B09 PDF crop, five engineering curves, physical units and wide CSV',async({page})=>{
 test.setTimeout(180_000);
 const panel=await openFlange(page);
 const svg=panel.locator('svg[aria-label="Chart point selection"]');
 for(const [button,x,y,label,value] of [['Pick X1',64.8,223.5,'X anchor 1 value','0'],['Pick X2',406,221.7,'X anchor 2 value','100'],['Pick Y1',64.8,223.5,'Y anchor 1 value','0'],['Pick Y2',64.8,63.5,'Y anchor 2 value','10']] as const){
  await panel.getByRole('button',{name:button,exact:true}).click();
  await svg.scrollIntoViewIfNeeded();const b=await svg.boundingBox();if(!b)throw Error('No chart crop');
  await svg.click({position:{x:x/438*b.width,y:y/272*b.height}});
  await panel.getByLabel(label,{exact:true}).fill(value);
 }
 await panel.getByText('Precise anchor positions (%)',{exact:true}).click();
 for(const [name,x,y] of [['X1',64.8,223.5],['X2',406,221.7],['Y1',64.8,223.5],['Y2',64.8,63.5]] as const){
  await panel.getByLabel(name+' source x percent',{exact:true}).fill(String(x/438*100));
  await panel.getByLabel(name+' source y percent',{exact:true}).fill(String(y/272*100));
 }
 await panel.getByLabel('X axis multiplier',{exact:true}).selectOption('1000');
 await panel.getByLabel('Y axis multiplier',{exact:true}).selectOption('1000');
 await panel.getByRole('button',{name:'Recover straight lines',exact:true}).click();
 await expect(panel.getByRole('status').filter({hasText:'5 estimated straight-line candidates'})).toBeVisible({timeout:60000});
 await panel.getByText('Batch curve selection (0)',{exact:true}).click();
 await panel.getByRole('button',{name:'Select all nonduplicate curves',exact:true}).click();
 await expect(panel.getByText('Batch curve selection (5)',{exact:true})).toBeVisible();
 await panel.getByLabel('Start',{exact:true}).fill('0');
 await panel.getByLabel('End',{exact:true}).fill('70000');
 await panel.getByLabel('Step',{exact:true}).fill('5000');
 await panel.getByRole('button',{name:'Sample selected curves',exact:true}).click();
 const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Wide batch CSV',exact:true}).click()]);
 const file=await download.path();if(!file)throw Error('Missing CSV');
 const lines=(await readFile(file,'utf8')).trimEnd().split(/\r?\n/);
 expect(lines[0].split(',')).toHaveLength(6);
 const rows=lines.slice(1).map(line=>line.split(',').map(v=>v===''?null:Number(v)));
 expect(rows).toHaveLength(15);
 expect(rows.at(-1)).toEqual([70000,null,null,null,null,null]);
 const ref=pressureReference;
 const errors:number[]=[];
 ref.forEach((r,i)=>r.y.forEach((expected,j)=>{const row=rows.find(v=>v[0]===r.start+j*5000);expect(row?.[i+1]).not.toBeNull();expect(row?.[i+1]).toBeDefined();errors.push(Math.abs(row![i+1]!-expected));}));
 expect(errors).toHaveLength(42);
 const report=JSON.stringify({count:errors.length,maePsi:errors.reduce((a,b)=>a+b,0)/errors.length,maxPsi:Math.max(...errors),errors});
 const reportPath=test.info().outputPath('CT-B09-browser-errors.json');
 await writeFile(reportPath,report);
 await test.info().attach('CT-B09-browser-errors.json',{path:reportPath,contentType:'application/json'});
 // Check the real XLSX emitted by the browser, not just the helper's return value.
 const [excel]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Wide batch Excel',exact:true}).click()]);
 const excelPath=await excel.path();if(!excelPath)throw Error('Missing Excel export');
 const workbook=await JSZip.loadAsync(await readFile(excelPath));
 const sheet=await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
 expect(sheet).toContain('<c r="A2"><v>0</v></c>');
 expect(sheet).toContain('<c r="A16"><v>70000</v></c>');
 for(const col of ['B','C','D','E','F'])expect(sheet).toContain('<c r="'+col+'16"/>');
 // Compare each numeric or absent cell with the actual exported CSV.
 rows.forEach((row,i)=>row.forEach((value,j)=>{
  const address=String.fromCharCode(65+j)+(i+2);
  const numberCell=new RegExp('<c r="'+address+'"><v>([^<]+)</v></c>').exec(sheet);
  if(value===null)expect(sheet).toContain('<c r="'+address+'"/>');
  else {expect(numberCell).not.toBeNull();expect(Number(numberCell![1])).toBe(value);}
 }));
 expect(Math.max(...errors)).toBeLessThan(200);
 await page.getByRole('button',{name:'Close Chart to Table',exact:true}).filter({visible:true}).first().click();
 await page.getByRole('button',{name:'Chart to Table',exact:true}).filter({visible:true}).first().click();
 await expect(panel.getByRole('button',{name:'Wide batch CSV',exact:true})).toBeVisible();
 await panel.getByRole('button',{name:'Wide batch to Writer',exact:true}).click();
 await expect(page.getByTestId('ocr-writer-connected-summary')).toHaveAttribute('data-status','success',{timeout:20000});
 await page.getByRole('tab',{name:'Write',exact:true}).click();
 const [project]=await Promise.all([page.waitForEvent('download',{timeout:25000}),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
 const projectPath=await project.path();if(!projectPath)throw Error('Missing Writer project');
 const archive=await JSZip.loadAsync(await readFile(projectPath));
 const elements=JSON.parse(await archive.file('writer-elements.json')!.async('string')) as import('../src/core/writer-v2/types').WriterElementV2[];
 const tables=elements.filter(e=>e.id.startsWith('chart-table-'));
 expect(tables).toHaveLength(1);expect(tables[0].type).toBe('tableBox');
 const table=tables[0].tableData!;
 expect(table.columns).toHaveLength(6);expect(table.rows).toHaveLength(15);
 expect(table.hasHeaderRow).toBe(true);
 expect(table.rows.map(r=>r.cells.map(c=>c.text))).toEqual(rows.map(r=>r.map(v=>v===null?'':String(v))));
 await test.info().attach('CT-B09-writer-table.json',{body:JSON.stringify(table),contentType:'application/json'});
});

async function openFlange(page:Page,tonalMargins=false){
 const pdf=await PDFDocument.create(),w=438/.84,h=272/.84;
 const p=pdf.addPage([w,h]),png=await pdf.embedPng(await flangeBenchmarkPng(tonalMargins));
 expect(png.width).toBe(438);expect(png.height).toBe(272);
 p.drawImage(png,{x:w*.08,y:h*.08,width:438,height:272});
 await stubNativeFilePickers(page);await page.goto('./');
 const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
 await picker.setFiles({name:'CT-B09-flange.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
 await expect(page.locator('[data-page="1"] canvas')).toBeVisible({timeout:20000});
 await page.getByRole('button',{name:'OCR',exact:true}).click();
 await page.getByRole('tab',{name:'Annotate'}).click();
 await page.getByRole('button',{name:'More',exact:true}).click();
 await page.getByRole('menuitem',{name:/OCR Area/}).click();
 const capture=page.getByTestId('writer-overlay-capture').first();
 await expect(capture).toBeVisible();const box=await capture.boundingBox();if(!box)throw Error('No capture box');
 await page.mouse.move(box.x+box.width*.08,box.y+box.height*.08);await page.mouse.down();
 await page.mouse.move(box.x+box.width*.92,box.y+box.height*.92,{steps:8});await page.mouse.up();
 await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
 await page.getByTestId('ocr-region-select').first().click();
 await page.getByRole('button',{name:'Chart to Table',exact:true}).filter({visible:true}).first().click();
 const panel=page.getByTestId('chart-to-table-workspace').filter({visible:true}).first();
 await expect(panel.getByAltText('Original chart crop')).toBeVisible({timeout:30000});
 return panel;
}

test('CT-B09 automatic chart calibration reads ticks and scale words without manual anchors',async({page,browser})=>{
 test.setTimeout(240_000);
 const panel=await openFlange(page,true);
 await panel.getByRole('button',{name:'Auto calibrate',exact:true}).click();
 await expect(panel.getByRole('status').filter({hasText:/Detected \d+ X ticks and \d+ Y ticks/})).toBeVisible({timeout:120000});
 const status=await panel.getByRole('status').filter({hasText:/Detected \d+ X ticks and \d+ Y ticks/}).innerText();
 const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Save chart JSON',exact:true}).click()]);
 const path=await download.path();if(!path)throw Error('Missing chart JSON');
 const json=JSON.parse(await readFile(path,'utf8'));
 const {recoverPoint}=await import('../src/core/chart/manualChart');
 const center=recoverPoint(json.draft,{x:(64.8+406)/2/438,y:(223.5+63.5)/2/272});
 const reportPath=test.info().outputPath('CT-B09-auto-calibration.json');
 await writeFile(reportPath,JSON.stringify({status,axes:{x:json.draft.x,y:json.draft.y},center,labels:json.draft.extraction?.labels},null,2));
 const match=/Detected (\d+) X ticks and (\d+) Y ticks/.exec(status);
 expect(Number(match?.[1])).toBeGreaterThanOrEqual(3);expect(Number(match?.[2])).toBeGreaterThanOrEqual(3);
 await expect(panel.getByLabel('X axis multiplier',{exact:true})).toHaveValue('1000');
 await expect(panel.getByLabel('Y axis multiplier',{exact:true})).toHaveValue('1000');
 expect(center.x).not.toBeNull();expect(center.y).not.toBeNull();
 expect(Math.abs(center.x!-50000)).toBeLessThan(1800);
 expect(Math.abs(center.y!-5000)).toBeLessThan(200);
 // Exercise the whole numerical workflow with the OCR-fitted anchors and
 // factors untouched. The manual benchmark retains its independent oracle.
 await panel.getByRole('button',{name:'Recover straight lines',exact:true}).click();
 await expect(panel.getByRole('status').filter({hasText:'5 estimated straight-line candidates'})).toBeVisible({timeout:60000});
 await panel.getByText('Batch curve selection (0)',{exact:true}).click();
 await panel.getByRole('button',{name:'Select all nonduplicate curves',exact:true}).click();
 await expect(panel.getByText('Batch curve selection (5)',{exact:true})).toBeVisible();
 await panel.getByLabel('Start',{exact:true}).fill('0');
 await panel.getByLabel('End',{exact:true}).fill('70000');
 await panel.getByLabel('Step',{exact:true}).fill('5000');
 await panel.getByRole('button',{name:'Sample selected curves',exact:true}).click();
 const [csvDownload]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Wide batch CSV',exact:true}).click()]);
 const csvPath=await csvDownload.path();if(!csvPath)throw Error('Missing automatic calibration CSV');
 const csv=await readFile(csvPath,'utf8');
 await writeFile(test.info().outputPath('CT-B09-automatic-wide.csv'),csv);
 const lines=csv.trimEnd().split(/\r?\n/);
 expect(lines[0].split(',')).toHaveLength(6);
 const rows=lines.slice(1).map(line=>line.split(',').map(v=>v===''?null:Number(v)));
 const comparisons=pressureReference.flatMap((r,i)=>r.y.map((expected,j)=>{
  const x=r.start+j*5000,actual=rows.find(row=>row[0]===x)?.[i+1]??null;
  return {series:i+1,x,expected,actual,error:actual===null?null:Math.abs(actual-expected)};
 }));
 const errors=comparisons.flatMap(c=>c.error===null?[]:[c.error]);
 const report={count:errors.length,missing:comparisons.filter(c=>c.actual===null),maePsi:errors.length?errors.reduce((sum,v)=>sum+v,0)/errors.length:null,maxPsi:errors.length?Math.max(...errors):null,comparisons};
 await writeFile(test.info().outputPath('CT-B09-automatic-series.json'),JSON.stringify(report,null,2));
 expect(rows).toHaveLength(15);
 expect(rows.at(-1)).toEqual([70000,null,null,null,null,null]);
 expect(report.missing).toEqual([]);
 expect(errors).toHaveLength(42);
 expect(report.maxPsi).toBeLessThan(200);
 // Generate a longer table from the same automatically calibrated curves.
 await panel.getByLabel('End',{exact:true}).fill('100000');
 await panel.getByLabel('Step',{exact:true}).fill('1000');
 await panel.getByRole('button',{name:'Sample selected curves',exact:true}).click();
 const [longCsv]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Wide batch CSV',exact:true}).click()]);
 const longPath=await longCsv.path();if(!longPath)throw Error('Missing long CSV');
 const expected=(await readFile(longPath,'utf8')).trimEnd().split(/\r?\n/).slice(1).map(line=>line.split(','));
 expect(expected).toHaveLength(101);
 const [writer]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Wide Writer report (auto-flow)',exact:true}).click()]);
 const writerPath=await writer.path();if(!writerPath)throw Error('Missing Writer report');
 const bytes=await readFile(writerPath),archive=await JSZip.loadAsync(bytes);
 const elements=JSON.parse(await archive.file('writer-elements.json')!.async('string')) as import('../src/core/writer-v2/types').WriterElementV2[];
 expect(elements).toHaveLength(1);expect(elements[0].flowToPages).toBe(true);
 expect(elements[0].tableData?.rows.map(r=>r.cells.map(c=>c.text))).toEqual(expected);
 expect(archive.file('original.pdf')).toBeNull();
 const fresh=await browser.newContext();
 try{
  const reportPage=await fresh.newPage();await stubNativeFilePickers(reportPage);await reportPage.goto('./');
  await reportPage.getByRole('tab',{name:'Write',exact:true}).click();
  await reportPage.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'chart-wide-report.pdfhub.zip',mimeType:'application/zip',buffer:bytes});
  await expect.poll(async()=>{
   const alert=await reportPage.getByRole('alert').filter({hasText:/Auto-flow|column edges/}).allTextContents();
   if(alert.length) return alert.join('; ');
   return await reportPage.getByTestId('writer-blank-page-canvas').count()>1?'paginated':'waiting for pagination';
  },{timeout:30000}).toBe('paginated');
  const pageCount=await reportPage.getByTestId('writer-blank-page-canvas').count();
  await reportPage.getByRole('tab',{name:'File',exact:true}).click();
  const [flat]=await Promise.all([reportPage.waitForEvent('download'),reportPage.getByRole('button',{name:'Export flattened PDF',exact:true}).click()]);
  const flatPath=await flat.path();if(!flatPath)throw Error('Missing paginated PDF');
  const pdf=await getDocument({data:new Uint8Array(await readFile(flatPath))}).promise;
  try{
   expect(pdf.numPages).toBe(pageCount);expect(pdf.numPages).toBeGreaterThan(1);
   const queryX=elements[0].rect.x+(elements[0].tableData?.defaultCellStyle?.padding??3);
   const printedRows:string[]=[],printedNumbers:string[]=[];
   for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber++){
    const printed=await (await pdf.getPage(pageNumber)).getTextContent();
    printedRows.push(...printed.items.flatMap(item=>'str' in item&&Math.abs(item.transform[4]-queryX)<.1&&/^\d+$/.test(item.str)?[item.str]:[]));
    printedNumbers.push(...printed.items.flatMap(item=>'str' in item&&/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(item.str)?[item.str]:[]));
   }
   expect(printedRows).toEqual(expected.map(row=>row[0]));
   expect(printedNumbers).toEqual(expected.flat().filter(Boolean));
  }finally{await pdf.destroy();}
  await writeFile(test.info().outputPath('CT-B09-writer-pagination.json'),JSON.stringify({rows:expected.length,pageCount,editableTableCount:elements.length}));
 }finally{await fresh.close();}
});
