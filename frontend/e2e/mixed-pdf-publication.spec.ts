import { expect, test, type Page, type Download } from '@playwright/test';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { editableCopyAction } from './fixtures/fileRecovery';

test.use({viewport:{width:1440,height:1050},serviceWorkers:'block'});
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const tab=(page:Page,name:string)=>page.getByRole('tab',{name,exact:true}).click();
const target='mixed-publication-output.pdf';

async function fixture(){
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica);
  const first=doc.addPage([612,792]),control=doc.addPage([500,400]);
  first.drawText('SOURCE ROW',{font,x:72,y:710,size:12});
  control.drawText('UNCHANGED CONTROL',{font,x:40,y:300,size:12});
  const field=doc.getForm().createTextField('tag');
  field.setText('SOURCE-TAG');field.addToPage(first,{x:72,y:320,width:160,height:24});
  return doc.save({useObjectStreams:false});
}
async function readDisk(page:Page){
  return Uint8Array.from(await page.evaluate(async name=>{
    const root=await navigator.storage.getDirectory();
    const handle=await root.getFileHandle(name);
    return [...new Uint8Array(await (await handle.getFile()).arrayBuffer())];
  },target));
}
async function download(page:Page,click:()=>Promise<void>){
  const [d]=await Promise.all([page.waitForEvent('download',{timeout:90_000}),click()]);
  return new Uint8Array(await readFile(await d.path()));
}
function decodedControl(doc:PDFDocument){
  const page=doc.getPage(1),contents=page.node.lookup(PDFName.of('Contents'));
  const refs=contents instanceof PDFArray?contents.asArray():[page.node.get(PDFName.of('Contents'))!];
  return refs.map(ref=>{
    const stream=doc.context.lookup(ref);
    if(!(stream instanceof PDFRawStream))throw Error('Expected decoded control stream');
    return Array.from(decodePDFRawStream(stream).decode());
  });
}
async function setWriter(page:Page,text:string,existing=false){
  await tab(page,'Write');
  if(existing)await page.locator('[data-writer-v2-element-id]').first().dblclick({position:{x:45,y:16}});
  else await button(page,'Writer Box').click();
  const edit=page.getByLabel('Writer rich text inline editor');
  await expect(edit).toBeVisible();
  await edit.press('Control+A');await page.keyboard.insertText(text);
  await edit.press('Control+Enter');
  await expect(page.locator('[data-writer-v2-element-id]').first().getByText(text,{exact:true})).toBeVisible();
}

test('all seven mixed PDF publication routes preserve native edits, Writer, form receipts and bookmark',async({page},info)=>{
  test.setTimeout(300_000);
  await stubNativeFilePickers(page);
  await page.addInitScript(()=>Object.defineProperty(navigator,'pdfViewerEnabled',{configurable:true,value:false}));
  await page.goto('./');
  const source=await fixture(),original=await PDFDocument.load(source);
  const control=decodedControl(original);
  const chooser=page.waitForEvent('filechooser');
  await button(page,'Browse Files').click();
  await (await chooser).setFiles({name:'mixed-source.pdf',mimeType:'application/pdf',buffer:Buffer.from(source)});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  // Real native source edit, before other overlay authoring.
  await page.getByTitle('PDF text',{exact:true}).click();
  const select=page.getByTestId('existing-text-span-select');
  const option=select.locator('option').filter({hasText:/^SOURCE ROW(?:\s|$)/});
  await expect(option).toHaveCount(1);
  const priorId=(await option.getAttribute('value'))!;
  await select.selectOption(priorId);
  await page.getByTestId('existing-text-replacement-input').fill('EDITED ROW');
  await page.getByTestId('existing-text-check-btn').click();
  await expect(page.getByText('Native replacement available',{exact:true})).toBeVisible();
  await page.getByTestId('existing-text-apply-btn').click();
  await expect.poll(async()=>select.locator('option').evaluateAll((nodes,id)=>nodes.some(node=>(node as HTMLOptionElement).value===id),priorId)).toBe(false);
  const form=page.getByTestId('acroform-field-tag');
  await expect(form).toHaveValue('SOURCE-TAG');
  await form.fill('PUBLISHED-TAG');
  await button(page,'Bookmarks').click();
  await page.getByPlaceholder('Page 1',{exact:true}).fill('MIXED-BOOKMARK');
  await button(page,'Add Bookmark').click();
  // Title resets only after the real IndexedDB write completes.
  await expect(page.getByPlaceholder('Page 1',{exact:true})).toHaveValue('');
  await tab(page,'Annotate');await button(page,'Comment').click();
  await page.locator('[data-page="1"]').click({position:{x:210,y:395}});
  await expect(page.locator('[data-page="1"] [data-annotation-type="comment"]')).toHaveCount(1);
  await setWriter(page,'WRITER-ONE');
  const writerId=await page.locator('[data-writer-v2-element-id]').first().getAttribute('data-writer-v2-element-id');
  expect(writerId).toBeTruthy();

  let expectedNativeText = 'EDITED ROW';
  async function check(route:string,bytes:Uint8Array,writer:string,flat:boolean,archival=false){
    await writeFile(info.outputPath(route+'.pdf'),bytes);
    const doc=await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    // Archival remediation may legitimately re-encode source streams; other
    // publication routes must preserve the untouched decoded control page.
    if(!archival)expect(decodedControl(doc)).toEqual(control);
    const outline=doc.catalog.lookup(PDFName.of('Outlines'),PDFDict);
    const first=outline.lookup(PDFName.of('First'),PDFDict);
    expect(first.lookup(PDFName.of('Dest'),PDFArray).get(0).toString()).toBe(doc.getPage(0).ref.toString());
    const notes=(doc.getPage(0).node.Annots()?.asArray()??[]).filter(ref=>doc.context.lookupMaybe(ref,PDFDict)?.lookupMaybe(PDFName.of('Subtype'),PDFName)?.decodeText()==='Text');
    expect(notes).toHaveLength(flat?0:1);
    if(flat)expect(doc.getForm().getFields()).toHaveLength(0);
    else expect(doc.getForm().getTextField('tag').getText()).toBe('PUBLISHED-TAG');
    const read=await getDocument({data:bytes.slice()}).promise;
    try{
      const text=(await (await read.getPage(1)).getTextContent({disableNormalization:true})).items.map(i=>'str' in i?i.str:'').join(' ');
      const other=(await (await read.getPage(2)).getTextContent()).items.map(i=>'str' in i?i.str:'').join(' ');
      expect(text).toContain(expectedNativeText);expect(text).not.toContain('SOURCE ROW');
      if (expectedNativeText === 'FINAL ROW') expect(text).not.toContain('EDITED ROW');
      expect(text.split(writer)).toHaveLength(2);
      if(flat)expect(text).toContain('PUBLISHED-TAG');
      expect(other).toContain('UNCHANGED CONTROL');
      if(archival)expect(doc.catalog.lookup(PDFName.of('OutputIntents'),PDFArray).size()).toBeGreaterThan(0);
    }finally{await read.destroy();}
  }

  // First Save chooses a destination (Save As semantics). Use a real
  // Chromium OPFS file handle instead of automating an OS picker dialog.
  await page.evaluate(name=>{
    window.showSaveFilePicker=async()=> (await navigator.storage.getDirectory()).getFileHandle(name,{create:true});
  },target);
  await tab(page,'File');await button(page,'Save').click();
  await expect(page.getByText('Saved Successfully',{exact:true}).last()).toBeVisible();
  await check('01-save-as',await readDisk(page),'WRITER-ONE',false);
  // The previous journey only filled forms AFTER a native edit. Exercise
  // a native mutation AFTER a verified disk receipt, keeping live form data.
  await page.getByTitle('PDF text',{exact:true}).click();
  const nextOption=select.locator('option').filter({hasText:/^EDITED ROW(?:\s|$)/});
  await expect(nextOption).toHaveCount(1);
  const editedId=(await nextOption.getAttribute('value'))!;
  await select.selectOption(editedId);
  await page.getByTestId('existing-text-replacement-input').fill('FINAL ROW');
  await page.getByTestId('existing-text-check-btn').click();
  await expect(page.getByText('Native replacement available',{exact:true})).toBeVisible();
  await page.getByTestId('existing-text-apply-btn').click();
  await expect.poll(async()=>select.locator('option').evaluateAll((nodes,id)=>nodes.some(node=>(node as HTMLOptionElement).value===id),editedId)).toBe(false);
  await expect(form).toHaveValue('PUBLISHED-TAG');
  expectedNativeText = 'FINAL ROW';
  // Do not recreate the disappeared Writer element or increase the timeout.
  // Verify the same editable physical object across native history navigation.
  await expect(select.locator('option').filter({hasText:/^FINAL ROW(?:\s|$)/})).toHaveCount(1);
  await page.getByTitle('Undo',{exact:true}).click();
  await expect(select.locator('option').filter({hasText:/^EDITED ROW(?:\s|$)/})).toHaveCount(1);
  await expect(form).toHaveValue('PUBLISHED-TAG');
  await page.getByTitle('Redo',{exact:true}).click();
  await expect(select.locator('option').filter({hasText:/^FINAL ROW(?:\s|$)/})).toHaveCount(1);
  await expect(form).toHaveValue('PUBLISHED-TAG');
  await tab(page,'Write');
  await expect(page.locator('[data-writer-v2-element-id]')).toHaveCount(1);
  await expect(page.locator('[data-writer-v2-element-id]').first()).toHaveAttribute('data-writer-v2-element-id',writerId!);
  await expect(page.locator('[data-writer-v2-element-id]').first().getByText('WRITER-ONE',{exact:true})).toBeVisible();
  await setWriter(page,'WRITER-TWO',true);
  await tab(page,'File');await button(page,'Save').click();
  await expect.poll(async()=>{
    const doc=await getDocument({data:await readDisk(page)}).promise;
    try{return (await (await doc.getPage(1)).getTextContent()).items.map(i=>'str' in i?i.str:'').join(' ').includes('WRITER-TWO');}
    finally{await doc.destroy();}
  },{timeout:90_000}).toBe(true);
  await check('02-save',await readDisk(page),'WRITER-TWO',false);
  await page.evaluate(()=>Reflect.deleteProperty(window,'showSaveFilePicker'));
  await check('03-editable-copy',await download(page,async()=>{await (await editableCopyAction(page)).click();}),'WRITER-TWO',false);
  await tab(page,'File');
  await check('04-flattened',await download(page,()=>button(page,'Export flattened PDF').click()),'WRITER-TWO',true);
  await tab(page,'Write');
  await check('05-writer-pdf',await download(page,()=>button(page,'Flatten').click()),'WRITER-TWO',true);
  await page.keyboard.press('Control+p');
  const print=page.getByRole('dialog',{name:'Print PDF'});
  await expect(print.getByText(/Print PDF ready/)).toBeVisible();
  await check('06-print',await download(page,()=>print.getByRole('button',{name:'Download print PDF'}).click()),'WRITER-TWO',true);
  await tab(page,'File');await button(page,'Export PDF/A').click();
  await expect(page.getByTestId('pdfa-export-submit')).toBeEnabled({timeout:30_000});
  const downloads:Download[]=[];
  const collect=(d:Download)=>downloads.push(d);
  page.on('download',collect);
  try{
    await page.getByTestId('pdfa-export-submit').click();
    await expect.poll(()=>downloads.length,{timeout:90_000}).toBeGreaterThanOrEqual(2);
    const pdf=downloads.find(d=>d.suggestedFilename().endsWith('-candidate.pdf'));
    expect(pdf).toBeTruthy();
    await check('07-pdfa',new Uint8Array(await readFile(await pdf!.path())),'WRITER-TWO',true,true);
  }finally{page.off('download',collect);}
});
