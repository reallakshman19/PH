import { openEnggTools, openCanvasWorkspace } from './fixtures/enggTools';
import { expect,test,type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { concatTransformationMatrix,degrees,PDFDocument,popGraphicsState,pushGraphicsState,StandardFonts,rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function start(page:Page,source:Buffer,profile:string,box:[number,number,number,number], beforeRecognize?:()=>Promise<void>) {
  await page.setViewportSize({width:1700,height:1250});
  await stubNativeFilePickers(page);
  await page.goto('./');
  const origin=new URL(page.url()).origin;
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin===origin||['blob:','data:'].includes(url.protocol)?route.continue():route.abort();
  });
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await picker.setFiles({name:'guided-ocr.pdf',mimeType:'application/pdf',buffer:source});
  const pdf=page.getByRole('region',{name:'Normal PDF'});
  await expect(pdf.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasWorkspace(page);
  await page.getByRole('button',{name:'PDF sources',exact:true}).click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await regions.getByRole('button',{name:'Draw new region'}).click();
  const view=regions.getByTestId('source-region-page');
  const b=(await view.boundingBox())!;
  await page.mouse.move(b.x+box[0]*b.width,b.y+box[1]*b.height);
  await page.mouse.down();
  await page.mouse.move(b.x+box[2]*b.width,b.y+box[3]*b.height,{steps:5});await page.mouse.up();
  await regions.getByLabel('Name',{exact:true}).fill('Review crop');
  await regions.getByRole('tab',{name:'OCR',exact:true}).click();
  await regions.getByLabel('Read as').selectOption(profile);
  await regions.getByRole('button',{name:'Save region',exact:true}).click();
  await beforeRecognize?.();
  await regions.getByRole('button',{name:'Recognize area',exact:true}).click();
  const review=page.getByRole('region',{name:'Source region OCR review'});
  return {pdf,review};
}

test('clean region preserves native text only within the marked crop and does not persist OCR',async({page})=>{
  const doc=await PDFDocument.create(),s=doc.addPage([500,400]);
  s.drawText('Preserve 14.5 mm',{x:70,y:295,size:20});
  s.drawText('OUTSIDE',{x:380,y:295,size:20});
  const source=Buffer.from(await doc.save());
  const {pdf,review}=await start(page,source,'clean-text',[0.08,0.13,0.64,0.48]);
  await expect(review.getByRole('heading',{name:'Native PDF text'})).toBeVisible({timeout:15000});
  await expect(review.getByTestId('guided-region-ocr-text')).toHaveText('Preserve 14.5 mm');
  await expect(review.getByTestId('guided-region-ocr-text')).not.toContainText('OUTSIDE');
  await expect(review).toContainText('Source page 1 · Temporary preview of the marked area.');
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await review.getByRole('button',{name:'Copy preview text'}).click();
  await expect(review.getByRole('status')).toContainText('Preview text copied');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('Preserve 14.5 mm');
  await review.getByRole('button',{name:'Back to Source Regions'}).click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(regions.getByRole('button',{name:'Recognize area'})).toBeEnabled();
  await expect(regions.getByTestId('source-region-page').locator('svg rect')).toHaveCount(1);
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);
  await page.getByRole('tab',{name:'Write'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(source);
  const engineering=await zip.file('engineering.json')!.async('text');
  expect(JSON.parse(engineering).regions).toMatchObject([{name:'Review crop',ocrProfile:'clean-text'}]);
  expect(engineering).not.toContain('Preserve');
  expect(zip.file('ocr/result.json')).toBeNull();
});

test('low-contrast scan uses the local OCR engine and links a number to the original crop',async({page})=>{
  test.setTimeout(105000);
  const image=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=900;c.height=260;
    const ctx=c.getContext('2d')!;
    ctx.fillStyle='#b4b4b4';ctx.fillRect(0,0,900,260);
    ctx.fillStyle='#8c8c8c';ctx.font='bold 86px Arial';ctx.fillText('Reading 18.5 kN',60,163);
    return c.toDataURL('image/png');
  });
  const doc=await PDFDocument.create(),s=doc.addPage([500,400]);
  s.drawImage(await doc.embedPng(image),{x:50,y:205,width:360,height:104});
  // Hold the first language request to prove Cancel hides any late result and
  // Retry uses the same rectangle instead of asking for another selection.
  const hold = /eng\.traineddata(?:\.gz)?(?:\?|$)/;
  let release=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;});
  let languageRequested=false;
  const {review}=await start(page,Buffer.from(await doc.save()),'low-contrast',[0.07,0.17,0.85,0.55],
    ()=>page.route(hold,async route=>{
      languageRequested=true;
      await held;
      await route.continue().catch(()=>{ /* Aborted request after cancelling OCR. */ });
    }));
  try {
    await expect(review.getByRole('button',{name:'Cancel OCR'})).toBeVisible();
    await expect.poll(()=>languageRequested,{timeout:20000}).toBe(true);
    await review.getByRole('button',{name:'Cancel OCR'}).click();
    await expect(review.getByRole('status')).toHaveText('Region OCR cancelled.');
    await expect(review.getByTestId('guided-region-ocr-text')).toHaveCount(0);
  } finally {
    release();
    await page.unroute(hold);
  }
  await review.getByRole('button',{name:'Retry recognition'}).click();
  await expect(review.getByTestId('guided-region-ocr-text')).toContainText('18.5',{timeout:85000});
  await expect(review.getByLabel('Original OCR crop')).toBeVisible();
  const token=review.getByRole('button',{name:/^18\.5 \(/});
  await token.click();
  await expect(review.locator('svg rect')).toHaveCount(1);
});

test('digital filled-rule table uses the native reading in the existing review',async({page})=>{
  const doc=await PDFDocument.create(),s=doc.addPage([500,400]);
  const font=await doc.embedFont(StandardFonts.Helvetica);
  // A real digital PDF table, not a rendered screenshot or mocked OCR output.
  for(const x of [60,210,360])s.drawRectangle({x:x-.2,y:140,width:.4,height:180,color:rgb(0,0,0),borderWidth:0});
  for(const y of [140,200,260,320])s.drawRectangle({x:60,y:y-.2,width:300,height:.4,color:rgb(0,0,0),borderWidth:0});
  for(const [r,row] of [['Case','Value'],['A','-1722'],['B','001']].entries())
    for(const [c,value] of row.entries())s.drawText(value,{x:76+150*c,y:292-60*r,size:14,font});
  const {review}=await start(page,Buffer.from(await doc.save()),'ruled-table',[.10,.17,.74,.67]);
  const table=review.getByRole('table',{name:'Region table candidates'});
  await expect(review.getByTestId('source-ocr-processing')).toContainText('Not required (native)',{timeout:30000});
  await expect(table.locator('tr')).toHaveCount(3);
  await expect(table.getByRole('button',{name:'Row 2, column 2'})).toContainText('PDF: -1722');
  await expect(table.getByRole('button',{name:'Row 3, column 2'})).toContainText('PDF: 001');
});

test('ruled-table crop keeps native cell text on a rotated CropBox',async({page})=>{
  test.setTimeout(110000);
  const doc=await PDFDocument.create(),s=doc.addPage([630,560]);
  s.setCropBox(20,30,580,500);s.setRotation(degrees(90));
  s.pushOperators(pushGraphicsState(),concatTransformationMatrix(0,1,-1,0,600,30));
  const font=await doc.embedFont(StandardFonts.Helvetica);
  const columns=[72,190,310,428],rows=[252,312,372,432,492];
  for(const x of columns)s.drawLine({start:{x,y:252},end:{x,y:492},thickness:2});
  for(const y of rows)s.drawLine({start:{x:72,y},end:{x:428,y},thickness:2});
  for(const [row,values] of [['Name','Reading','Unit'],['Sample A','-9.77','m/s'],['Sample B','12','m/s'],['Sample C','15','m/s']].entries()){
    for(const [col,text] of values.entries())s.drawText(text,{x:columns[col]+10,y:454-row*60,size:16,font});
  }
  s.pushOperators(popGraphicsState());
  const {review}=await start(page,Buffer.from(await doc.save()),'ruled-table',[0.128,0.138,0.872,0.58]);
  const table=review.getByRole('table',{name:'Region table candidates'});
  await expect(table.locator('tr')).toHaveCount(4,{timeout:90000});
  const cell=table.getByRole('button',{name:'Row 2, column 2'});
  await expect(cell).toContainText('PDF: -9.77');
  await cell.click();
  await expect(review.locator('svg rect')).toHaveCount(1);
});


test('a mixed source page runs paragraph, equation, and ruled-table plans independently',async({page})=>{
  test.setTimeout(150000);
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=450;canvas.height=273;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='white';ctx.fillRect(0,0,450,273);ctx.fillStyle='black';ctx.font='52px serif';
    ctx.fillText('F = G',36,128);ctx.fillText('m1 m2',192,91);ctx.fillRect(186,110,190,3);ctx.fillText('r²',256,169);
    return canvas.toDataURL('image/png');
  });
  const doc=await PDFDocument.create(),sheet=doc.addPage([480,380]);
  sheet.drawText('Paragraph witness 22.5 mm',{x:36,y:345,size:14});
  sheet.drawImage(await doc.embedPng(image),{x:260,y:240,width:150,height:91});
  const columns=[40,124,208,292],rows=[44,84,124,164];
  for(const x of columns)sheet.drawLine({start:{x,y:44},end:{x,y:164},thickness:2});
  for(const y of rows)sheet.drawLine({start:{x:40,y},end:{x:292,y},thickness:2});
  for(const [row,values] of [['Name','Reading','Unit'],['Torque','18','N m'],['Pressure','22','kPa']].entries()){
    for(const [col,text] of values.entries())sheet.drawText(text,{x:columns[col]+9,y:140-row*40,size:13});
  }
  const {review}=await start(page,Buffer.from(await doc.save()),'equation',[0.51,0.132,0.91,0.39]);
  const sourceReview=review.filter({has:page.getByRole('button',{name:'Back to Source Regions',exact:true})});
  await expect(sourceReview.getByTestId('source-ocr-processing')).toContainText('Original pixels',{timeout:60000});
  await expect(sourceReview.getByText(/Automatic image-to-LaTeX is unavailable/)).toBeVisible();
  await expect(sourceReview.getByText('Paragraph witness 22.5 mm')).toHaveCount(0);
  const formula='F=G\\frac{m_1m_2}{r^2}';
  await sourceReview.getByRole('textbox',{name:'Source equation LaTeX'}).fill(formula);
  await expect(sourceReview.getByLabel('Source equation preview').locator('svg')).toBeVisible();
  const compare=sourceReview.getByRole('button',{name:'Compare area with PaddleOCR'});
  if(await compare.count()){
    await compare.click();
    await expect(sourceReview.getByText(/^Original pixels · \d+ × \d+ px · Review only$/)).toBeVisible({timeout:65000});
  }
  await sourceReview.getByRole('button',{name:'Review this area in OCR'}).click();
  const sidebarReview=review.filter({has:page.getByRole('button',{name:'Back to OCR tools',exact:true})});
  await expect(sidebarReview.getByRole('textbox',{name:'Source equation LaTeX'})).toHaveValue(formula);
  await sidebarReview.getByRole('button',{name:'Back to OCR tools'}).click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(regions).toBeVisible();
  async function add(name:string,profile:string,cleanupLabel:string,cleanup:string,box:[number,number,number,number]) {
    await regions.getByRole('button',{name:'Draw new region'}).click();
    const view=regions.getByTestId('source-region-page');
    await view.scrollIntoViewIfNeeded();
    const b=(await view.boundingBox())!;
    await page.mouse.move(b.x+box[0]*b.width,b.y+box[1]*b.height);
    await page.mouse.down();
    await page.mouse.move(b.x+box[2]*b.width,b.y+box[3]*b.height,{steps:5});
    await page.mouse.up();
    await regions.getByLabel('Name',{exact:true}).fill(name);
    await regions.getByLabel('Read as').selectOption(profile);
    await regions.getByLabel(cleanupLabel).selectOption(cleanup);
    await regions.getByRole('button',{name:'Save region',exact:true}).click();
  }
  await add('Paragraph','clean-text','Image cleanup for this area','faint',[0.05,0.035,0.80,0.126]);
  await add('Table','ruled-table','Cell image cleanup','contrast',[0.06,0.534,0.64,0.914]);
  await regions.getByRole('button',{name:'Batch OCR review'}).click();
  const batch=page.getByRole('region',{name:'Batch OCR review',exact:true});
  for(const name of ['Review crop','Paragraph','Table'])await batch.getByRole('checkbox',{name:new RegExp(name)}).check();
  await batch.getByRole('button',{name:'Run selected regions'}).click();
  await expect(batch.getByText('3 of 3 finished',{exact:true})).toBeVisible({timeout:85000});
  await batch.getByRole('button',{name:'Review Paragraph'}).click();
  await expect(batch.getByTestId('source-ocr-processing')).toContainText('Adaptive threshold');
  await expect(batch.getByTestId('guided-region-ocr-text')).toContainText('22.5');
  await batch.getByRole('button',{name:'Review Table'}).click();
  await expect(batch.getByTestId('source-ocr-processing')).toContainText('Original pixels');
  await expect(batch.getByTestId('source-ocr-processing')).toContainText('Cell cleanup: Contrast stretch');
  await expect(batch.getByRole('table',{name:'Region table candidates'}).getByRole('button',{name:'Row 2, column 2'})).toContainText('18');
  await batch.getByRole('button',{name:'Review Review crop'}).click();
  await expect(batch.getByTestId('source-ocr-processing')).toContainText('Original pixels');
  await expect(batch.getByRole('textbox',{name:'Source equation LaTeX'})).toHaveValue('');
});

// Image-only PDF: there is no native text layer that can accidentally satisfy
// the recognition assertions. Use the same Source Region workflow as above.
test('degraded scanned ruled table inserts editable OCR values and preserves source bytes',async({page})=>{
  test.setTimeout(150000);
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=900;canvas.height=540;
    const ctx=canvas.getContext('2d')!;
    const paper=ctx.createLinearGradient(0,0,900,540);
    paper.addColorStop(0,'#d3d3d3');paper.addColorStop(1,'#fafafa');
    ctx.fillStyle=paper;ctx.fillRect(0,0,900,540);
    const columns=[25,315,605,875],rows=[18,188,358,508];
    const bend=(x:number)=>10*(1-x/900)**2;
    ctx.strokeStyle='#777';ctx.lineWidth=4;
    for(const y of rows){
      ctx.beginPath();ctx.moveTo(columns[0],y+bend(columns[0]));
      for(let x=columns[0]+1;x<=columns[3];x++)ctx.lineTo(x,y+bend(x));
      ctx.stroke();
    }
    for(const x of columns){
      ctx.beginPath();ctx.moveTo(x,rows[0]+bend(x));ctx.lineTo(x,rows[3]+bend(x));ctx.stroke();
    }
    ctx.font='bold 54px Arial';ctx.fillStyle='#686868';
    for(const [r,values] of [['Item','Load','Unit'],['Pump','18.5','kN'],['Valve','42','kN']].entries())
      for(const [c,value] of values.entries())ctx.fillText(value,columns[c]+22,rows[r]+106+bend(columns[c]));
    // Deterministic sparse paper speckles; no randomized test variability.
    for(let i=0;i<1600;i++){
      const x=(i*173+19)%900,y=(i*233+41)%540;
      ctx.fillStyle=i%3?'#c5c5c5':'#e8e8e8';ctx.fillRect(x,y,1,1);
    }
    return canvas.toDataURL('image/png');
  });
  const doc=await PDFDocument.create(),sheet=doc.addPage([500,400]);
  sheet.drawImage(await doc.embedPng(image),{x:50,y:84,width:400,height:240});
  const original=Buffer.from(await doc.save());
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const source=await getDocument({data:Uint8Array.from(original)}).promise;
  try{expect((await (await source.getPage(1)).getTextContent()).items).toHaveLength(0);}
  finally{await source.destroy();}
  const {review}=await start(page,original,'ruled-table',[.10,.19,.90,.79]);
  const table=review.getByRole('table',{name:'Region table candidates'});
  await expect(table.locator('tr')).toHaveCount(3,{timeout:90000});
  await expect(table.locator('td')).toHaveCount(9);
  await expect(table.getByRole('button',{name:'Row 2, column 2'})).toContainText('18.5');
  await expect(table.getByRole('button',{name:'Row 3, column 2'})).toContainText('42');
  const [areaCsv] = await Promise.all([page.waitForEvent('download'), review.getByRole('button', { name: 'Download CSV', exact: true }).click()]);
  const areaCsvText = await readFile(await areaCsv.path(), 'utf8');
  expect(areaCsv.suggestedFilename()).toBe('Review crop-p1.csv');
  expect(areaCsvText.split('\r\n').slice(0, 2)).toEqual(['"Item","Load","Unit"', '"Pump","18.5","kN"']);
  // Do not require a specific OCR guess for the faint last unit. The Writer and
  // project checks below verify that export did not replace or drop that value.
  expect(areaCsvText).toMatch(/"Valve","42","[^"\r\n]+"\r\n$/);

  await review.getByRole('button',{name:'Insert Table',exact:true}).click();
  await expect(review.getByRole('status').filter({hasText:'Table inserted into Writer'})).toBeVisible();
  await review.getByRole('button',{name:'Back to Source Regions'}).click();
  await page.getByRole('button', { name: 'Back to PDF' }).click({ timeout: 5000 });
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const writerTable = page.locator('[data-writer-table-box-root]');
  await expect(writerTable).toBeVisible();
  await writerTable.click({ position: { x: 15, y: 15 }, timeout: 5000 });
  const properties = page.getByRole('complementary', { name: 'Table properties' });
  await expect(properties).toBeVisible();
  const [writerCsv] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), properties.getByRole('button', { name: 'Download CSV', exact: true }).click()]);
  expect(await readFile(await writerCsv.path(), 'utf8')).toBe(areaCsvText);
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(original);
  const elements=JSON.parse(await zip.file('writer-elements.json')!.async('text'));
  const model=elements.find((e:{type:string})=>e.type==='tableBox');
  expect(model?.tableData?.columns).toHaveLength(3);
  expect(model?.tableData?.rows).toHaveLength(3);
  expect(model?.tableData?.rows[1].cells[1].text).toBe('18.5');
  expect(model?.tableData?.rows[2].cells[1].text).toBe('42');
  expect(areaCsvText).toContain(JSON.stringify(model.tableData.rows[2].cells[2].text)+'\r\n');
});

test('wide scanned line list previews merged cells and inserts a structured Writer table',async({page})=>{
  test.setTimeout(100_000);
  const values=['P-010','P-020','P-030','P-040','P-050','P-060','P-070','P-080','P-090','P-100','P-110','P-120'];
  const image=await page.evaluate(values=>{
    const canvas=document.createElement('canvas');
    canvas.width=3600;canvas.height=350;
    const paint=canvas.getContext('2d')!;
    paint.fillStyle='white';paint.fillRect(0,0,canvas.width,canvas.height);
    paint.fillStyle='black';paint.font='bold 44px Arial';
    for(const y of [12,80,142,205,268,335])paint.fillRect(18,y,3564,3);
    for(let column=0;column<=12;column++){
      const left=column===12?3579:18+column*297, top=column===0||column===12?12:80;
      paint.fillRect(left,top,3,338-top);
    }
    paint.fillText('ENGINEERING LINE LIST',36,61);
    for(let row=0;row<4;row++)for(let column=0;column<12;column++){
      paint.fillText(row===0?'TAG':values[(column+row-1)%12],38+column*297,126+row*63);
    }
    return canvas.toDataURL('image/png');
  },values);
  const doc=await PDFDocument.create(),sheet=doc.addPage([1260,225]);
  sheet.drawImage(await doc.embedPng(image),{x:30,y:30,width:1200,height:350/3});
  const original=Buffer.from(await doc.save());
  await page.setViewportSize({width:1700,height:1250});
  await stubNativeFilePickers(page);
  await page.goto('./');
  const origin=new URL(page.url()).origin;
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin===origin||['blob:','data:'].includes(url.protocol)?route.continue():route.abort();
  });
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await picker.setFiles({name:'wide-scanned-line-list.pdf',mimeType:'application/pdf',buffer:original});
  await (await openEnggTools(page)).getByRole('button',{name:'Region based OCR',exact:true}).click();
  const crop=page.getByTestId('guided-crop-page-1');
  await crop.scrollIntoViewIfNeeded();
  const box=(await crop.boundingBox())!;
  await page.mouse.move(box.x+.02*box.width,box.y+.33*box.height);
  await page.mouse.down();
  await page.mouse.move(box.x+.98*box.width,box.y+.89*box.height,{steps:6});
  await page.mouse.up();
  const review=page.getByRole('region',{name:'Region based OCR workspace'});
  await review.getByRole('radio',{name:'Ruled table'}).click();
  await review.getByRole('button',{name:'Read this area'}).click();
  const table=review.getByRole('table',{name:'Region table candidates'});
  await expect(table.locator('tr')).toHaveCount(5,{timeout:55_000});
  await expect(table.locator('tr').first().locator('td')).toHaveAttribute('colspan','12');
  await expect(table).toContainText('ENGINEERING LINE LIST');
  await expect(table.getByRole('button',{name:'Row 3: P-010'})).toBeVisible();
  await table.getByRole('button',{name:'Row 3: P-010'}).click();
  await expect(review.locator('svg rect')).toHaveCount(1);
  await review.getByRole('button',{name:'Insert Table',exact:true}).click();
  await expect(review.getByRole('status').filter({hasText:'Table inserted into Writer'})).toBeVisible();
  await review.getByRole('button',{name:'Back to PDF'}).click();
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(original);
  const elements=JSON.parse(await zip.file('writer-elements.json')!.async('text'));
  const model=elements.find((e:{type:string})=>e.type==='tableBox');
  expect(model?.tableData?.columns).toHaveLength(12);
  expect(model?.tableData?.rows).toHaveLength(5);
  expect(model?.tableData?.rows[0].cells[0]).toMatchObject({text:'ENGINEERING LINE LIST',colSpan:12});
  expect(model?.tableData?.rows[2].cells[0].text).toBe('P-010');
});
