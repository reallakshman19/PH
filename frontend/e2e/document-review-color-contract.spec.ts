import { expect, test, type Page, type Locator } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import {openWriterReviewMode} from './fixtures/documentReviewNavigation';

// Exercise the actual Select Box extraction and editable preview, not a
// fabricated review result. Desktop replays the owner's public page 6.
async function openTable(page: Page, narrow: boolean) {
  await stubNativeFilePickers(page);
  await page.goto('./');
  let pageNumber=6, bounds=[43/842,168/595,798/842,362/595];
  if(narrow){
    const pdf=await PDFDocument.create(),sheet=pdf.addPage([240,180]);
    const font=await pdf.embedFont(StandardFonts.Helvetica);
    for(const x of [20,120,220])sheet.drawLine({start:{x,y:60},end:{x,y:150},thickness:.5,color:rgb(0,0,0)});
    for(const y of [60,90,120,150])sheet.drawLine({start:{x:20,y},end:{x:220,y},thickness:.5,color:rgb(0,0,0)});
    for(const [i,row] of [['Tag','Qty'],['PS-001','-6.35'],['PS-002','0.0040']].entries()){
      for(const [j,value] of row.entries())sheet.drawText(value,{x:28+100*j,y:130-30*i,size:10,font});
    }
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
    await chooser.setFiles({name:'real-color-grid.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
    pageNumber=1;bounds=[17/240,27/180,223/240,123/180];
  }else{
    await page.getByRole('button',{name:'Open benchmark PDF',exact:true}).click();
    const index=page.getByRole('textbox',{name:/Page \d+ of 8/});
    await expect(index).toBeVisible();
    await index.fill('6');await index.press('Enter');
    await expect(page.getByRole('textbox',{name:'Page 6 of 8'})).toBeVisible();
  }
  const canvas=page.locator(`[data-page="${pageNumber}"] canvas`).first();
  await expect(canvas).toBeVisible();
  await openWriterReviewMode(page);
  await page.getByRole('button',{name:'Copy Region',exact:true}).click();
  const layer=page.locator(`[data-select-box-copy-layer][aria-label="Select Box Copy layer page ${pageNumber}"]`);
  await layer.scrollIntoViewIfNeeded();
  const box=await layer.boundingBox();
  if(!box)throw Error('Missing real Select Box layer');
  const start={x:box.x+box.width*bounds[0],y:box.y+box.height*bounds[1]};
  const end={x:box.x+box.width*bounds[2],y:box.y+box.height*bounds[3]};
  await expect.poll(()=>layer.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),start)).toBe(true);
  await expect.poll(()=>layer.evaluate((el,p)=>el.contains(document.elementFromPoint(p.x,p.y)),end)).toBe(true);
  const original=await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL());
  await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:10});await page.mouse.up();
  const panel=page.locator('[data-select-box-copy-ux-panel]');
  await expect(panel).toBeVisible({timeout:30000});
  await panel.getByRole('radio',{name:'table',exact:true}).check();
  await panel.getByRole('button',{name:'Show Table Preview',exact:true}).click();
  return {panel,canvas,original};
}

function luminance(color:string) {
  const c=/^rgb\(\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)\s*\)$/.exec(color)?.slice(1).map(Number);
  if(!c)throw Error('Expected opaque computed color: '+color);
  const l=c.map(v=>{const a=v/255;return a<=.04045?a/12.92:((a+.055)/1.055)**2.4;});
  return .2126*l[0]+.7152*l[1]+.0722*l[2];
}
async function verifyColors(panel:Locator,theme:'light'|'dark'){
  await expect(panel).toHaveCSS('color-scheme',theme);
  const samples=await panel.locator('strong, .document-review-muted, [data-select-box-copy-text-preview], [data-select-box-copy-confidence-badge], [data-select-box-copy-inspector] span, input[type="text"], input:not([type]), button:not(:disabled)').evaluateAll(nodes=>nodes.map(node=>{
    const fg=getComputedStyle(node).color;
    let current:Element|null=node,bg='';
    while(current){
      bg=getComputedStyle(current).backgroundColor;
      if(bg!=='rgba(0, 0, 0, 0)'&&bg!=='transparent')break;
      current=current.parentElement;
    }
    return {fg,bg,label:node.getAttribute('aria-label')??node.textContent?.slice(0,40)??node.tagName};
  }));
  expect(samples.length).toBeGreaterThan(12);
  for(const sample of samples){
    const fg=luminance(sample.fg),bg=luminance(sample.bg);
    expect((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05),sample.label).toBeGreaterThanOrEqual(4.5);
  }
  const cell=panel.getByRole('textbox',{name:'Table cell 1-1',exact:true});
  await expect(cell).toHaveCSS('color-scheme',theme);
  const primary=await cell.evaluate(el=>({fg:getComputedStyle(el).color,bg:getComputedStyle(el).backgroundColor}));
  expect(luminance(primary.fg)>luminance(primary.bg)).toBe(theme==='dark');
}

for(const theme of ['light','dark'] as const){
  for(const narrow of [false,true]){
    test(`Select Box real table color contract: ${theme}, ${narrow?'narrow':'desktop benchmark page 6'}`,async({page,context},info)=>{
      test.setTimeout(90_000);
      await page.setViewportSize(narrow?{width:430,height:900}:{width:1440,height:1000});
      await page.emulateMedia({colorScheme:theme==='dark'?'light':'dark'});
      await page.addInitScript(value=>localStorage.setItem('theme',value),theme);
      await context.grantPermissions(['clipboard-read','clipboard-write']);
      const {panel,canvas,original}=await openTable(page,narrow);
      await verifyColors(panel,theme);
      const cell=panel.getByRole('textbox',{name:'Table cell 1-1',exact:true});
      await cell.fill('-0.0040');
      await expect(cell).toHaveValue('-0.0040');
      await expect(panel.locator('[data-select-box-copy-text-preview]')).toContainText('-0.0040');
      await panel.getByRole('button',{name:'Copy Table',exact:true}).click();
      await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toContain('-0.0040');
      expect(await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL())).toEqual(original);
      const box=await panel.boundingBox();expect(box?.width).toBeLessThanOrEqual((narrow?430:1440)-20);
      await panel.screenshot({path:info.outputPath('review-panel.png')});
    });
  }
}

test('system theme switches the existing real table panel without losing the edited draft',async({page})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({colorScheme:'light'});
  await page.addInitScript(()=>localStorage.setItem('theme','system'));
  const {panel,canvas,original}=await openTable(page,false);
  const cell=panel.getByRole('textbox',{name:'Table cell 1-1',exact:true});
  await cell.fill('Theme ownership -6.35');
  await verifyColors(panel,'light');
  await page.emulateMedia({colorScheme:'dark'});
  await verifyColors(panel,'dark');
  await expect(cell).toHaveValue('Theme ownership -6.35');
  expect(await canvas.evaluate(el=>(el as HTMLCanvasElement).toDataURL())).toEqual(original);
});
