import { expect, test, type Page, type Locator } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { openEnggTools } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import {openWriterReviewMode,openVerifiedOcrArea,openNativeReview} from './fixtures/documentReviewNavigation';

type Theme='light'|'dark';
type Surface='guided table'|'verified OCR'|'MTO'|'Writer table'|'native text';
const values=[['Tag','Description','Qty','Unit'],['P-201','Pipe','6.50','m'],['P-202','Valve','2','pcs']];
async function openSource(page:Page){
  await stubNativeFilePickers(page);
  const doc=await PDFDocument.create(),sheet=doc.addPage([320,220]);
  const font=await doc.embedFont(StandardFonts.Helvetica);
  const edges=[12,86,166,235,308],top=184,bottom=64,rowHeight=40;
  for(const x of edges)sheet.drawLine({start:{x,y:bottom},end:{x,y:top},thickness:1});
  for(let y=bottom;y<=top;y+=rowHeight)sheet.drawLine({start:{x:edges[0],y},end:{x:edges[4],y},thickness:1});
  values.forEach((row,i)=>row.forEach((v,j)=>sheet.drawText(v,{x:edges[j]+5,y:top-i*rowHeight-25,size:10,font})));
  sheet.drawText('NATIVE NOTE',{x:20,y:28,size:12,font});
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files',exact:true}).click()]);
  await chooser.setFiles({name:'review-color-source.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}

// Measure actual computed CSS, including transparent descendants and the
// native option menu. Use the browser's own color conversion for CSS Color 4.
async function assertReadable(scope:Locator,theme:Theme){
  await expect(scope).toBeVisible();
  await expect(scope).toHaveCSS('color-scheme',theme);
  const readings=await scope.evaluate(root=>{
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true})!;
    function rgb(color:string){
      ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
      return Array.from(ctx.getImageData(0,0,1,1).data);
    }
    function luminance(c:number[]){
      const a=c.slice(0,3).map(n=>{const v=n/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
      return .2126*a[0]+.7152*a[1]+.0722*a[2];
    }
    function backdrop(node:Element){
      let current:Element|null=node;const layers:number[][]=[];
      while(current){
        const c=rgb(getComputedStyle(current).backgroundColor);
        if(c[3])layers.push(c);
        if(c[3]===255)break;
        current=current.parentElement;
      }
      return layers.reverse().reduce((b,f)=>f.slice(0,3).map((v,i)=>v*f[3]/255+b[i]*(1-f[3]/255)),[255,255,255]);
    }
    const candidates=[root,...root.querySelectorAll('h3,h4,.document-review-field,.document-review-field option,.document-review-button,.document-review-muted')];
    return candidates.flatMap(node=>{
      if(node.matches(':disabled')||getComputedStyle(node).display==='none'||getComputedStyle(node).visibility==='hidden')return [];
      if(node.tagName!=='OPTION'&&!node.getClientRects().length)return [];
      const fg=rgb(getComputedStyle(node).color),bg=backdrop(node);
      const fore=luminance(fg),back=luminance(bg);
      return [{label:node.getAttribute('aria-label')||node.textContent?.trim().slice(0,50)||node.tagName,
        ratio:(Math.max(fore,back)+.05)/(Math.min(fore,back)+.05),
        field:node.matches('.document-review-field,.document-review-field option'),
        dark:fore>back,scheme:getComputedStyle(node).colorScheme}];
    });
  });
  expect(readings.length).toBeGreaterThan(1);
  for(const r of readings){
    expect(r.ratio,r.label).toBeGreaterThanOrEqual(4.5);
    if(r.field){expect(r.dark,r.label).toBe(theme==='dark');expect(r.scheme,r.label).toBe(theme);}
  }
}
async function guided(page:Page,surface:'guided table'|'MTO'){
  const tools=await openEnggTools(page);
  await tools.getByRole('button',{name:surface==='MTO'?'Read MTO':'Region based OCR',exact:true}).click();
  await page.getByRole('button',{name:'Use whole page',exact:true}).click();
  if(surface==='MTO'){
    const review=page.getByRole('region',{name:'Material table review'});
    const grid=review.getByRole('table',{name:'Editable material table'});
    await expect(grid).toBeVisible({timeout:45_000});
    const quantity=grid.getByRole('textbox',{name:/^Quantity row /}).first();
    await expect(quantity).toHaveValue('6.50');
    return {review,quantity};
  }
  const setup=page.getByRole('region',{name:'Region based OCR',exact:true});
  await setup.getByRole('radio',{name:'Ruled table'}).click();
  await setup.getByRole('button',{name:'Read this area'}).click();
  const review=page.getByRole('region',{name:'Source region OCR review',exact:true});
  const grid=review.getByRole('table',{name:'Region table candidates'});
  await expect(grid).toContainText('6.50',{timeout:45_000});
  return {review,quantity:null};
}
async function verified(page:Page){
  await openVerifiedOcrArea(page);
  const capture=page.locator('[data-page="1"]').getByTestId('writer-overlay-capture');
  await capture.scrollIntoViewIfNeeded();
  const b=await capture.boundingBox();if(!b)throw Error('Missing OCR capture');
  const start={x:b.x+b.width*8/320,y:b.y+b.height*30/220};
  const end={x:b.x+b.width*312/320,y:b.y+b.height*161/220};
  for(const point of [start,end])await expect.poll(()=>capture.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),point)).toBe(true);
  await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:8});await page.mouse.up();
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
  await page.getByTestId('ocr-region-select').click();
  const review=page.getByRole('region',{name:'Verified table'});
  await review.getByRole('button',{name:'Read ruled table'}).click();
  await expect(review.getByRole('table',{name:'Detected table cells'}).locator('tr')).toHaveCount(3,{timeout:60_000});
  await review.getByRole('button',{name:'Row 2, column 3',exact:true}).click();
  const field=review.getByRole('textbox',{name:'Cell value'});
  await field.fill('6.50');
  await review.getByRole('button',{name:'Confirm cell',exact:true}).click();
  await expect(field).toHaveValue('6.50');
  return review;
}
async function writer(page:Page){
  const {review}=await guided(page,'guided table');
  await review.getByRole('button',{name:'Insert Table',exact:true}).click();
  await expect(review.getByRole('status').filter({hasText:'Table inserted into Writer'})).toBeVisible();
  await review.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await openWriterReviewMode(page);
  const box=page.locator('[data-writer-table-box-root]').first();
  await expect(box).toBeVisible();
  const properties=page.locator('[data-writer-table-properties="true"]');
  // Durable table insertion already selects the inserted table. If selection
  // is not present, exercise its real body cell, not a covered top-left chip.
  if(!(await properties.isVisible()))await box.locator('[data-writer-table-body-cell]').first().click();
  await expect(properties).toBeVisible();
  const row=properties.getByRole('combobox').first();
  await row.selectOption('1');
  await expect(row).toHaveValue('1');
  const cell=properties.getByRole('textbox',{name:'Selected table cell text'});
  await expect(cell).toBeVisible();
  await cell.fill('P-201 EDIT');
  await expect(cell).toHaveValue('P-201 EDIT');
  return properties;
}
async function native(page:Page){
  await openNativeReview(page);
  const review=page.getByTestId('existing-text-inspector');
  const select=review.getByTestId('existing-text-span-select');
  const option=select.locator('option').filter({hasText:'NATIVE NOTE'});
  await expect(option).toHaveCount(1);
  const value=await option.getAttribute('value');if(!value)throw Error('Missing native option');
  await select.selectOption(value);
  const field=review.getByTestId('existing-text-replacement-input');
  await expect(field).toBeVisible();
  await field.fill('NATIVE NOTE -0.0040');
  await expect(field).toHaveValue('NATIVE NOTE -0.0040');
  return review;
}

const surfaces:Surface[]=['guided table','verified OCR','MTO','Writer table','native text'];
for(const theme of ['light','dark'] as const)for(const narrow of [false,true])for(const surface of surfaces){
  test(`document review ${surface}: ${theme} ${narrow?'narrow':'desktop'}`,async({page},info)=>{
    test.setTimeout(120_000);
    await page.setViewportSize(narrow?{width:430,height:900}:{width:1536,height:1030});
    await page.emulateMedia({colorScheme:theme==='dark'?'light':'dark'});
    await page.addInitScript(value=>localStorage.setItem('theme',value),theme);
    await openSource(page);
    let review:Locator;
    if(surface==='guided table')review=(await guided(page,'guided table')).review;
    else if(surface==='verified OCR')review=await verified(page);
    else if(surface==='Writer table')review=await writer(page);
    else if(surface==='native text')review=await native(page);
    else {
      const mto=await guided(page,'MTO');review=mto.review;
      await mto.quantity!.fill('6.75');
      await review.getByRole('checkbox',{name:/^Select material row /}).first().check();
      const [file]=await Promise.all([page.waitForEvent('download'),review.getByRole('button',{name:'Export checked rows as CSV'}).click()]);
      expect(await readFile(await file.path(),'utf8')).toContain('6.75');
    }
    await assertReadable(review,theme);
    await review.screenshot({path:info.outputPath('review.png')});
  });
}
