import {expect,test,type Page} from '@playwright/test';
import {PDFDocument,PDFName,PDFDict,PDFArray,PDFRawStream} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {readFile} from 'node:fs/promises';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test.use({viewport:{width:1440,height:1000},serviceWorkers:'block'});
const families=[
  {id:'Carlito',label:'Carlito',face:'carlito'},
  {id:'Caladea',label:'Caladea',face:'caladea'},
  {id:'NotoSans',label:'Noto Sans',face:'notoSans'},
  {id:'NotoSerif',label:'Noto Serif',face:'notoSerif'},
  {id:'LiberationSans',label:'Liberation Sans',face:'liberationSans'},
  {id:'Tinos',label:'Tinos',face:'tinos'},
  {id:'Cousine',label:'Cousine',face:'cousine'},
];
const key=PDFName.of;
const norm=(name:string)=>name.replace(/[^a-z0-9]/gi,'').toLowerCase();
function embeddedNames(fonts:PDFDict|undefined){
  return (fonts?.entries()??[]).flatMap(([name])=>{
    const dict=fonts!.lookupMaybe(name,PDFDict);
    return dict?.get(key('Subtype'))?.toString()==='/Type0'?[dict.get(key('BaseFont'))?.toString()??'']:[];
  });
}
async function open(page:Page,bytes:Uint8Array){
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'Browse Files',exact:true}).click();
  await (await chooser).setFiles({name:'catalog-integration.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}
async function download(page:Page,name:string){
  await page.getByRole('tab',{name:'File',exact:true}).click();
  const [saved]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name,exact:true}).click()]);
  return new Uint8Array(await readFile((await saved.path())!));
}
async function pageText(bytes:Uint8Array){
  const pdf=await getDocument({data:bytes.slice()}).promise;
  try{return (await (await pdf.getPage(1)).getTextContent()).items.flatMap(item=>'str' in item?[item.str]:[]).join('');}
  finally{await pdf.destroy();}
}
for(const family of families){
  test('native explicit '+family.label+' uses the selected physical embedded face',async({page})=>{
    const doc=await PDFDocument.create(),sheet=doc.addPage([612,792]);
    const font=await doc.embedFont('Helvetica');
    sheet.drawText('SOURCE LABEL',{x:72,y:700,font,size:14});
    sheet.drawText('CONTROL ROW',{x:72,y:500,font,size:14});
    await open(page,await doc.save());
    await page.getByTitle('PDF text',{exact:true}).click();
    const select=page.getByTestId('existing-text-span-select');
    const option=select.locator('option').filter({hasText:'SOURCE LABEL'});
    await expect(option).toHaveCount(1);
    const old=(await option.getAttribute('value'))!;
    await select.selectOption(old);
    await page.getByLabel('Replacement font',{exact:true}).selectOption(family.id);
    await page.getByTestId('existing-text-replacement-input').fill('EDITED LABEL');
    await page.getByTestId('existing-text-check-btn').click();
    await expect(page.getByText(/Missing glyphs use bundled font/).first()).toBeVisible();
    await page.getByTestId('existing-text-apply-btn').click();
    await expect.poll(async()=>await select.locator('option').evaluateAll((options,id)=>options.some(o=>(o as HTMLOptionElement).value===id),old)).toBe(false);
    await expect(page.getByText('Existing text updated',{exact:true}).last()).toBeVisible();
    const bytes=await download(page,'Save');
    expect(await pageText(bytes)).toContain('EDITED LABEL');
    expect(await pageText(bytes)).not.toContain('SOURCE LABEL');
    expect(await pageText(bytes)).toContain('CONTROL ROW');
    const result=await PDFDocument.load(bytes);
    expect(embeddedNames(result.getPage(0).node.Resources()?.lookupMaybe(key('Font'),PDFDict)).some(name=>norm(name).includes(norm(family.id)))).toBe(true);
  });

  test('Free Text callout '+family.label+' uses matching appearance font',async({page})=>{
    const doc=await PDFDocument.create();doc.addPage([612,792]);
    await open(page,await doc.save());
    await page.getByRole('tab',{name:'Annotate',exact:true}).click();
    await page.getByRole('button',{name:'Callout',exact:true}).click();
    await page.getByTestId('annotation-creation-hit-target').click({position:{x:200,y:160}});
    const callout=page.locator('[data-annotation-type="callout"]').first();
    await callout.getByText('New callout',{exact:true}).dblclick();
    const editor=callout.getByRole('textbox',{name:'Callout text'});
    await expect(editor).toBeVisible();
    await editor.press('ControlOrMeta+A');
    await page.keyboard.insertText('Pipe 25');
    await callout.getByRole('combobox',{name:'Font Family'}).selectOption(family.face);
    await expect(editor).toHaveCSS('font-family',new RegExp(family.label,'i'));
    await callout.getByTitle('Commit (Enter)').click();
    await expect(editor).toHaveCount(0);
    const bytes=await download(page,'Save');
    const saved=await PDFDocument.load(bytes);
    const root=saved.getPage(0).node.lookup(key('Annots'),PDFArray).lookup(0,PDFDict);
    const appearance=root.lookup(key('AP'),PDFDict).lookup(key('N'),PDFRawStream);
    const fonts=appearance.dict.lookupMaybe(key('Resources'),PDFDict)?.lookupMaybe(key('Font'),PDFDict);
    expect(embeddedNames(fonts).some(name=>norm(name).includes(norm(family.id)))).toBe(true);
  });

  test('Writer '+family.label+' uses selected face for PDF output',async({page})=>{
    await stubNativeFilePickers(page);
    await page.goto('./');
    await page.getByRole('button',{name:'New Blank Document',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'New Blank Document'});
    await dialog.getByRole('tab',{name:'Writer',exact:true}).click();
    await dialog.getByRole('button',{name:'Create Writer document',exact:true}).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('tab',{name:'Write',exact:true}).click();
    await page.getByRole('button',{name:'Writer Box',exact:true}).click();
    await page.getByTestId('writer-blank-page-canvas').first().click({position:{x:100,y:130}});
    const editor=page.getByLabel('Writer rich text inline editor');
    if(!(await editor.isVisible()))await page.locator('[data-writer-v2-element-id]').first().dblclick({position:{x:20,y:15}});
    await expect(editor).toBeVisible();
    await editor.press('Control+A');
    await page.keyboard.insertText('CATALOG FONT TEST');
    await editor.press('Control+A');
    await page.getByRole('combobox',{name:'Font Family',exact:true}).selectOption(family.label);
    await editor.press('Control+Enter');
    await expect(editor).toHaveCount(0);
    const bytes=await download(page,'Export flattened PDF');
    expect(await pageText(bytes)).toContain('CATALOG FONT TEST');
    const saved=await PDFDocument.load(bytes);
    expect(saved.getPages().flatMap(p=>embeddedNames(p.node.Resources()?.lookupMaybe(key('Font'),PDFDict))).some(name=>norm(name).includes(norm(family.id)))).toBe(true);
  });
}
