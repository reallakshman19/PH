import { engineeringTools, openEnggTools, openCanvasWorkspace } from './fixtures/enggTools';
import { expect, test, type Page } from '@playwright/test';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function openSheets(page:Page) {
  await stubNativeFilePickers(page);
  const doc=await PDFDocument.create();
  const sheet=doc.addPage([420,320]);
  sheet.drawLine({start:{x:60,y:220},end:{x:250,y:220},thickness:1,color:rgb(0,0,0)});
  sheet.drawLine({start:{x:60,y:232},end:{x:250,y:232},thickness:1,color:rgb(0,0,0)});
  const rotated=doc.addPage([300,420]);
  rotated.setRotation(degrees(90));
  rotated.drawLine({start:{x:80,y:65},end:{x:80,y:210},thickness:1,color:rgb(0,0,0)});
  const bytes=Buffer.from(await doc.save());
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'guided-two-sheets.pdf',mimeType:'application/pdf',buffer:bytes});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await expect(page.getByRole('group',{ name:'Engineering tools' })).toHaveCount(0);
  await openEnggTools(page);
  return bytes;
}

async function crop(page:Page,n:number,rect:[number,number,number,number]) {
  const overlay=page.getByTestId('guided-crop-page-'+n);
  await expect(overlay).toBeVisible();
  await overlay.scrollIntoViewIfNeeded();
  const box=(await overlay.boundingBox())!;
  const [x,y,w,h]=rect;
  const from={x:box.x+box.width*x,y:box.y+box.height*y};
  await expect.poll(()=>overlay.evaluate((el,pt)=>el.contains(document.elementFromPoint(pt.x,pt.y)),from)).toBe(true);
  await page.mouse.move(from.x,from.y);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*(x+w),box.y+box.height*(y+h),{steps:6});
  await page.mouse.up();
}

test('converts from the main PDF, routes overrides, preserves source, and restores desktop panels on return',async({page,browser})=>{
  await page.setViewportSize({width:1536,height:1030});
  const input=await openSheets(page);
  const pdf=page.getByRole('region',{name:'Normal PDF'});
  const trigger=page.getByRole('button',{name:'Convert to Canvas',exact:true});
  const sidebar=page.getByTestId('sidebar-panel');
  const inspector=page.getByTestId('inspector-panel');
  const before=await pdf.boundingBox();
  const pdfScroll=pdf.getByRole('region',{name:'PDF viewport'});
  await pdfScroll.evaluate(el=>{el.scrollTop=32;});
  await trigger.click();
  await expect(page.getByRole('region',{name:'Select PDF area',exact:true})).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(inspector).toBeHidden();
  expect((await pdf.boundingBox())!.width).toBeGreaterThan(before!.width);
  await expect(pdf.getByTestId('guided-crop-page-1')).toBeVisible();
  await expect(page.getByRole('region',{name:'Source Regions',exact:true})).toHaveCount(0);
  await crop(page,1,[.10,.21,.56,.16]);
  const review=page.getByRole('region',{name:'Review Canvas region'});
  await expect(review.getByRole('heading')).toContainText('Page 1');
  await review.getByRole('combobox',{name:'Drawing type'}).selectOption('piping');
  await review.getByRole('combobox',{name:'Lines represent'}).selectOption('paired-outlines');
  await expect(review.getByRole('button',{name:'Open editable Canvas'})).toBeInViewport();
  await review.getByRole('button',{name:'Open editable Canvas'}).click();
  const result=page.getByRole('region',{name:'Editable Canvas',exact:true});
  const canvas=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
  await expect(result.getByTestId('v3-engine-used')).toContainText('piping-v3');
  await expect(result.getByTestId('v3-engine-used')).toHaveAttribute('data-representation','pipe-od');
  await expect(pdf).toBeHidden();
  await expect(page.getByRole('complementary',{name:'Engineering tool panel'})).toHaveCount(0);
  const [workspaceBounds,resultBounds]=await Promise.all([
    page.getByTestId('pdf-engineering-layout').boundingBox(), canvas.boundingBox(),
  ]);
  expect(resultBounds!.width).toBeCloseTo(workspaceBounds!.width,0);
  expect(resultBounds!.height).toBeCloseTo(workspaceBounds!.height,0);
  await expect(result.getByRole('button',{name:'Convert to Canvas',exact:true})).toBeEnabled();
  await expect(canvas.getByRole('button',{name:'Back to PDF',exact:true})).toBeFocused();
  const [download]=await Promise.all([page.waitForEvent('download'),result.getByRole('button',{name:'Save V3 project ZIP'}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  const project=JSON.parse(await zip.file('engineering-v3/project.json')!.async('text'));
  expect(project.regions).toHaveLength(1);
  const exported=project.regions[0].document.base;
  expect(exported.routes.length).toBeGreaterThan(0);
  expect(exported.acquired.input.region.rect.x).toBeCloseTo(42,0);
  await canvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(trigger).toBeFocused();
  await expect(sidebar).toBeVisible();
  await expect(inspector).toBeVisible();
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  expect((await pdf.boundingBox())!.width).toBeCloseTo(before!.width,0);

  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const [fullDownload]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const fullArchive=await readFile((await fullDownload.path())!);
  const fullZip=await JSZip.loadAsync(fullArchive);
  expect(await fullZip.file('original.pdf')!.async('nodebuffer')).toEqual(input);
  const engineering=JSON.parse(await fullZip.file('engineering.json')!.async('text'));
  expect(engineering.objects).toEqual([]);
  expect(engineering.regions).toMatchObject([{pageNumber:1,view:'plan',lines:'paired-outlines'}]);
  const fresh=await browser.newContext({viewport:{width:1536,height:1030}});
  try {
    const reopened=await fresh.newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab',{name:'Write',exact:true}).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({
      name:'guided-reopen.pdfhub.zip',mimeType:'application/zip',buffer:fullArchive,
    });
    await expect(reopened.locator('[data-page="1"] canvas').first()).toBeVisible();
    await openCanvasWorkspace(reopened);
    await reopened.getByRole('button',{name:'PDF sources',exact:true}).click();
    await expect(reopened.getByRole('button',{name:'Page 1 crop',exact:true})).toBeVisible();
  } finally { await fresh.close(); }

  // The converted crop is available to the existing tools after returning.
  await openCanvasWorkspace(page);
  await page.getByRole('button',{name:'PDF sources',exact:true}).click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(regions.getByRole('button',{name:'Page 1 crop'})).toBeVisible();
  await expect(regions.getByRole('tab',{name:'OCR',exact:true})).toBeVisible();
  await expect(regions.getByRole('tab',{name:'MTO',exact:true})).toBeVisible();
});

test('cancel and redraw do not save; rotated page falls back to editable Native CAD',async({page})=>{
  await openSheets(page);
  const trigger=page.getByRole('button',{name:'Convert to Canvas',exact:true});
  await trigger.click();
  await crop(page,1,[.10,.20,.56,.20]);
  await page.getByRole('button',{name:'Redraw',exact:true}).click();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('button',{name:'Next PDF page'}).click();
  await crop(page,2,[.08,.15,.54,.25]);
  const review=page.getByRole('region',{name:'Review Canvas region'});
  await expect(review.getByRole('heading')).toContainText('Page 2');
  await review.getByRole('combobox',{name:'Drawing type'}).selectOption('general-cad');
  await review.getByRole('button',{name:'Open editable Canvas'}).click();
  const result=page.getByRole('region',{name:'Editable Canvas',exact:true});
  const canvas=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
  await expect(result.getByRole('button',{name:'Native CAD',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(result.getByTestId('v3-engine-used')).toContainText('native-cad');
  await result.getByRole('button',{name:'Engineering routes',exact:true}).click();
  await result.getByRole('button',{name:'Convert to Canvas',exact:true}).click();
  await expect(result.getByRole('button',{name:'Native CAD',exact:true})).toHaveAttribute('aria-pressed','true');
  const native=result.getByRole('region',{name:'V3 native CAD tools'});
  const drawing=native.getByRole('img',{name:'Source-linked PDF CAD preview'});
  await expect(drawing).toBeVisible();
  const viewport = native.getByTestId('source-cad-viewport');
  const [canvasArea, canvasView] = await Promise.all([result.boundingBox(), viewport.boundingBox()]);
  expect(canvasView!.width).toBeGreaterThan(canvasArea!.width * .65);
  expect(canvasView!.height).toBeGreaterThan(canvasArea!.height * .5);
  await native.getByRole('toolbar',{name:'Native CAD drawing'}).getByRole('button',{name:'line',exact:true}).click();
  await drawing.click({position:{x:30,y:45}});
  await drawing.click({position:{x:110,y:75}});
  const [editedZip]=await Promise.all([page.waitForEvent('download'),result.getByRole('button',{name:'Save V3 project ZIP'}).click()]);
  const archive=await JSZip.loadAsync(await readFile((await editedZip.path())!));
  const project=JSON.parse(await archive.file('engineering-v3/project.json')!.async('text'));
  expect(project.regions).toHaveLength(1);
  expect(project.regions[0].document.base.acquired.input.region.pageNumber).toBe(2);
  expect(Object.values(project.regions[0].document.cadEdits)).toEqual(expect.arrayContaining([expect.objectContaining({native:expect.any(Object)})]));
  await canvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect((await engineeringTools(page)).getByRole('button',{name:'Canvas',exact:true})).toBeVisible();
});

test('narrow layout keeps open and Back to PDF in reach without a duplicate page viewer',async({page})=>{
  await page.setViewportSize({width:390,height:760});
  await openSheets(page);
  const trigger=page.getByRole('button',{name:'Convert to Canvas',exact:true});
  await trigger.click();
  await page.getByRole('button',{name:'Use whole page'}).focus();
  await page.keyboard.press('Enter');
  const review=page.getByRole('region',{name:'Review Canvas region'});
  await expect(review.getByRole('button',{name:'Open editable Canvas'})).toBeInViewport();
  await review.getByRole('combobox',{name:'Drawing type'}).selectOption('schematic');
  await review.getByRole('button',{name:'Open editable Canvas'}).click();
  const result=page.getByRole('region',{name:'Editable Canvas',exact:true});
  const canvas=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
  await expect(canvas.getByRole('button',{name:'Back to PDF',exact:true})).toBeInViewport();
  await expect(result.getByTestId('v3-engine-used')).toContainText('schematic-v3');
  await expect(page.getByRole('region',{name:'Normal PDF'})).toBeHidden();
  await expect(page.getByRole('complementary',{name:'Engineering tool panel'})).toHaveCount(0);
  const bounds=(await canvas.boundingBox())!;
  const workspace=(await page.getByTestId('pdf-engineering-layout').boundingBox())!;
  expect(bounds.width).toBeCloseTo(workspace.width,0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(390);
  await canvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(trigger).toBeVisible();
});

test('touch drag on the main PDF selects a region without triggering PDF tools',async({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:812},hasTouch:true,isMobile:true});
  try {
    const page=await context.newPage();
    await openSheets(page);
    await page.getByRole('button',{name:'Convert to Canvas',exact:true}).tap();
    const surface=page.getByTestId('guided-crop-page-1');
    await expect(surface).toBeVisible();
    const box=(await surface.boundingBox())!;
    const x=Math.round(Math.max(8,box.x+box.width*.15));
    const y=Math.round(Math.max(90,box.y+box.height*.24));
    const channel=await context.newCDPSession(page);
    await channel.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await channel.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+120,y:y+55}]});
    await channel.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(page.getByRole('region',{name:'Review Canvas region'})).toBeVisible();
    await page.getByRole('button',{name:'Cancel',exact:true}).tap();
    await expect(page.locator('[data-annotation-type]')).toHaveCount(0);
  } finally { await context.close(); }
});

test('suggests a schematic from source evidence but lets the user choose a different engine',async({page})=>{
  await stubNativeFilePickers(page);
  const doc=await PDFDocument.create();
  const sheet=doc.addPage([420,320]);
  sheet.drawLine({start:{x:50,y:180},end:{x:330,y:180}});
  sheet.drawLine({start:{x:60,y:190},end:{x:330,y:190}});
  for(const [x,tag] of [[100,'PT-101'],[220,'PT-102']] as const){
    sheet.drawCircle({x,y:230,size:16,borderWidth:1,borderColor:rgb(0,0,0)});
    sheet.drawText(tag,{x:x-12,y:228,size:7});
  }
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'schematic-evidence.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await openEnggTools(page);
  await page.getByRole('button',{name:'Convert to Canvas',exact:true}).click();
  await page.getByRole('button',{name:'Use whole page',exact:true}).click();
  const review=page.getByRole('region',{name:'Review Canvas region'});
  await expect(review.getByRole('status')).toContainText('Suggested: P&ID / PEFS');
  await expect(review.getByRole('combobox',{name:'Drawing type'})).toHaveValue('schematic');
  await review.getByRole('combobox',{name:'Drawing type'}).selectOption('general-cad');
  await expect(review.getByRole('status')).toContainText('Using General drawing');
  await review.getByRole('button',{name:'Open editable Canvas'}).click();
  await expect(page.getByTestId('v3-engine-used')).toContainText('native-cad');
});

test('dedicated Engg toolbar icons start separate main-PDF paths and return keyboard focus',async({page})=>{
  await page.setViewportSize({width:1536,height:1030});
  await openSheets(page);
  const tools=page.getByRole('group',{name:'Engineering tools'});
  const convert=tools.getByRole('button',{name:'Convert to Canvas',exact:true});
  const mto=tools.getByRole('button',{name:'Read MTO',exact:true});
  const ocr=tools.getByRole('button',{name:'Region based OCR',exact:true});
  const cad=tools.getByRole('button',{name:'Open CAD drawing',exact:true});
  const normalPdf=page.getByRole('region',{name:'Normal PDF'});
  for (const name of ['Canvas','MTO Takeoff','CAD & Scale']) {
    await expect(normalPdf.getByRole('button',{name,exact:true})).toHaveCount(0);
  }
  for (const name of ['Canvas','MTO Takeoff']) {
    await expect(tools.getByRole('button',{name,exact:true})).toBeVisible();
    await expect(normalPdf.getByRole('button',{name,exact:true})).toHaveCount(0);
  }
  await expect(tools.getByRole('button',{name:'CAD & Scale',exact:true})).toHaveCount(0);
  const canvas=await openCanvasWorkspace(page);
  await expect(canvas.getByRole('button',{name:'CAD & Scale',exact:true})).toBeVisible();
  await canvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(page.getByRole('button',{name:'Open Canvas & MTO',exact:true})).toHaveCount(0);
  for(const button of [cad,convert,mto,ocr]){
    await expect(button).toBeVisible();
    await expect(button.locator('svg[aria-hidden=true]')).toHaveCount(1);
  }
  await mto.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:/Read MTO: drag/})).toBeVisible();
  await crop(page,1,[.10,.15,.56,.30]);
  const material=page.getByRole('region',{name:'Material table review'});
  await expect(material).toBeVisible();
  await expect(page.getByRole('region',{name:'Editable Canvas',exact:true})).toHaveCount(0);
  await material.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(mto).toBeFocused();
  await ocr.click();
  await expect(page.getByRole('heading',{name:/Region based OCR: drag/})).toBeVisible();
  await crop(page,1,[.10,.16,.55,.30]);
  const reading=page.getByRole('region',{name:'Region based OCR workspace'});
  await expect(reading.getByRole('button',{name:'Read this area'})).toBeVisible();
  await expect(material).toHaveCount(0);
  await reading.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(ocr).toBeFocused();
  await convert.click();
  await expect(page.getByRole('heading',{name:'1. Drag a rectangle on the PDF'})).toBeVisible();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(convert).toBeFocused();
  await expect(page.locator('[data-annotation-type]')).toHaveCount(0);
});

test('320px toolbar and focused region flow are reachable without a second viewer',async({page})=>{
  await page.setViewportSize({width:320,height:760});
  await openSheets(page);
  const tools=page.getByRole('group',{name:'Engineering tools'});
  const mto=tools.getByRole('button',{name:'Read MTO',exact:true});
  const ocr=tools.getByRole('button',{name:'Region based OCR',exact:true});
  const convert=tools.getByRole('button',{name:'Convert to Canvas',exact:true});
  for (const button of [convert, mto, ocr, tools.getByRole('button',{name:'Open CAD drawing',exact:true})]) {
    await expect(button).toBeInViewport();
  }
  await mto.click();
  await page.getByRole('button',{name:'Use whole page'}).click();
  const material=page.getByRole('region',{name:'Material table review'});
  await expect(material.getByRole('button',{name:'Back to PDF'})).toBeInViewport();
  await expect(page.getByRole('region',{name:'Normal PDF',exact:true})).toBeVisible();
  const dock=page.getByRole('complementary',{name:'Engineering tool panel'});
  const dockBounds=(await dock.boundingBox())!;
  expect(dockBounds.x).toBeGreaterThanOrEqual(35);
  expect(dockBounds.x+dockBounds.width).toBeLessThanOrEqual(320);
  await dock.getByRole('button',{name:'Collapse engineering panel'}).click();
  await expect(material).toBeHidden();
  await dock.getByRole('button',{name:'Expand engineering panel'}).click();
  await expect(material).toBeVisible();
  await material.getByRole('button',{name:'Back to PDF'}).click();
  await expect(ocr).toBeInViewport();
  await ocr.click();
  await page.getByRole('button',{name:'Use whole page'}).click();
  const reading=page.getByRole('region',{name:'Region based OCR workspace'});
  await expect(reading.getByRole('button',{name:'Read this area'})).toBeInViewport();
  await reading.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(convert).toBeInViewport();
  await expect(page.getByRole('region',{name:'PDF viewport',exact:true})).toBeVisible();
});

test('MTO exports an edited table and OCR reviews the same PDF without a cross-tool write',async({page})=>{
  test.setTimeout(75_000);
  await page.setViewportSize({width:1536,height:1030});
  await stubNativeFilePickers(page);
  const doc=await PDFDocument.create();
  const sheet=doc.addPage([600,520]);
  const edges=[55,195,335,430,515], bottom=215, top=435, height=55;
  for(const x of edges)sheet.drawLine({start:{x,y:bottom},end:{x,y:top},thickness:1.4});
  for(let y=bottom;y<=top;y+=height)sheet.drawLine({start:{x:55,y},end:{x:515,y},thickness:1.4});
  const data=[['Tag','Description','Qty','Unit'],['P-201','Straight pipe','6.50','m'],['P-202','Return pipe','2','pcs'],['P-999','Unlinked spare','1','pcs']];
  data.forEach((row,i)=>row.forEach((value,j)=>sheet.drawText(value,{x:edges[j]+10,y:top-i*height-31,size:16})));
  sheet.drawText('INDEPENDENT WORKFLOW NOTE',{x:72,y:155,size:14});
  const bytes=Buffer.from(await doc.save());
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'standalone-material-and-text.pdf',mimeType:'application/pdf',buffer:bytes});
  await openEnggTools(page);
  await page.getByRole('button',{name:'Read MTO',exact:true}).click();
  await crop(page,1,[.065,.132,.82,.49]);
  const mto=page.getByRole('region',{name:'Material table review'});
  const table=mto.getByRole('table',{name:'Editable material table'});
  await expect(table).toBeVisible({timeout:25_000});
  const qty=table.getByRole('textbox',{name:/^Quantity row /}).first();
  await expect(qty).toHaveValue('6.50');
  await qty.fill('6.75');
  await table.getByRole('checkbox',{name:/^Select material row /}).first().check();
  await expect(mto.getByRole('button',{name:'Load checked to Canvas'})).toBeDisabled();
  const [exported]=await Promise.all([page.waitForEvent('download'),mto.getByRole('button',{name:'Export checked rows as CSV'}).click()]);
  expect(await readFile((await exported.path())!,'utf8')).toContain('6.75');
  await mto.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await page.getByRole('button',{name:'Region based OCR',exact:true}).click();
  await crop(page,1,[.09,.65,.60,.12]);
  const ocr=page.getByRole('region',{name:'Region based OCR workspace'});
  await ocr.getByRole('button',{name:'Read this area'}).click();
  await expect(ocr.getByText(/INDEPENDENT WORKFLOW NOTE/).first()).toBeVisible({timeout:25_000});
  const dock=page.getByRole('complementary',{name:'Engineering tool panel'});
  await dock.getByRole('button',{name:'Collapse engineering panel'}).click();
  await expect(ocr).toBeHidden();
  await expect(page.getByRole('region',{name:'Normal PDF'})).toBeVisible();
  await dock.getByRole('button',{name:'Expand engineering panel'}).click();
  await expect(ocr.getByText(/INDEPENDENT WORKFLOW NOTE/).first()).toBeVisible();
  await expect(page.getByRole('region',{name:'Material table review'})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Editable Canvas'})).toHaveCount(0);
  await ocr.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(page.locator('[data-annotation-type]')).toHaveCount(0);
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const [project]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await project.path())!));
  expect(await zip.file('original.pdf')!.async('nodebuffer')).toEqual(bytes);
  expect(zip.file('engineering.json')).toBeNull();
  expect(zip.file('ocr/manifest.json')).toBeNull();
  expect(await zip.file('writer-elements.json')!.async('text')).not.toContain('INDEPENDENT WORKFLOW NOTE');
});
