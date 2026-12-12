import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({serviceWorkers:'block',viewport:{width:1440,height:1050}});
const styles=['Regular','Bold','Italic','BoldItalic'] as const;
const characters=Array.from('Zs4éøΩβ−€ÅΔЖ±£µçñüäöØæœß§');
const labels=Array.from({length:25},(_,i)=>'ABC'+String.fromCharCode(65+Math.floor(i/5))+String.fromCharCode(65+i%5));
const y=(i:number)=>750-i*27;
function fontPath(style:string){return 'src/core/pdf-fonts/assets/ibm-plex/IBMPlexSans-'+style+'.ttf';}
async function decodedPage(bytes:Uint8Array,index:number){
  const pdf=await PDFDocument.load(bytes), page=pdf.getPage(index);
  const contents=page.node.lookup(PDFName.of('Contents'));
  const entries=contents instanceof PDFArray?contents.asArray():[page.node.get(PDFName.of('Contents'))!];
  return entries.map(ref=>Array.from(decodePDFRawStream(pdf.context.lookup(ref,PDFRawStream)).decode()));
}
for(const style of styles){
  test('local '+style+' font persists and recovers 25 absent glyph edits',async({page},testInfo)=>{
    test.setTimeout(360_000);
    const full=await readFile(fontPath(style));
    const outline=fontkit.create(full);
    expect(new Set(characters).size).toBe(25);
    for(const c of characters)expect(outline.hasGlyphForCodePoint(c.codePointAt(0)!)).toBe(true);
    const pdf=await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font=await pdf.embedFont(full,{subset:true,customName:outline.postscriptName});
    const first=pdf.addPage([612,792]),second=pdf.addPage([612,792]);
    labels.forEach((text,i)=>first.drawText(text,{font,x:72,y:y(i),size:12}));
    second.drawText('UNAFFECTED CONTROL',{font,x:72,y:700,size:12});
    const bytes=await pdf.save(), before=await decodedPage(bytes,1);
    await stubNativeFilePickers(page);
    const open=async(input:Uint8Array)=>{
      await page.goto('./');
      const chooser=page.waitForEvent('filechooser');
      await page.getByRole('button',{name:'Browse Files',exact:true}).click();
      await (await chooser).setFiles({name:'local-font-source.pdf',mimeType:'application/pdf',buffer:Buffer.from(input)});
    };
    await open(bytes);
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('link',{name:'PDF fonts'}).click();
    await page.getByLabel('Choose local font files').setInputFiles(fontPath(style));
    await page.getByRole('checkbox',{name:'I have permission to embed these fonts in editable PDFs.'}).check();
    await page.getByRole('button',{name:'Import fonts',exact:true}).click();
    await expect(page.getByRole('button',{name:'Remove '+outline.postscriptName})).toBeVisible();
    await page.getByRole('button',{name:'Close settings'}).click();
    // Fresh page reload, not just an in-memory font cache.
    await open(bytes);
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('link',{name:'PDF fonts'}).click();
    await expect(page.getByRole('button',{name:'Remove '+outline.postscriptName})).toBeVisible();
    await page.getByRole('button',{name:'Close settings'}).click();
    await page.getByTitle('PDF text',{exact:true}).click();
    const select=page.getByTestId('existing-text-span-select');
    const field=page.getByTestId('existing-text-replacement-input');
    const apply=page.getByTestId('existing-text-apply-btn');
    // Fidelity is code-point exact, not PDF.js display/search NFKC normalization (µ → μ).
    const expected=labels.map((label,i)=>label+characters[i%characters.length]);
    for(const [i,label] of labels.entries()){
      const option=select.locator('option').filter({hasText:new RegExp('^'+label+'(?:\\s|$)')});
      await expect(option).toHaveCount(1);
      const priorId=(await option.getAttribute('value'))!;
      await select.selectOption(priorId);
      await field.fill(expected[i]);
      await page.getByTestId('existing-text-check-btn').click();
      // A previous edit's success toast is not evidence for the current draft.
      const inspector=page.getByTestId('existing-text-inspector');
      await expect(inspector.getByText('Native replacement available',{exact:true})).toBeVisible();
      await expect(inspector.getByText(/Missing glyphs recovered from your matching local font/)).toBeVisible();
      await apply.click();
      await expect(apply).toHaveText('Apply text edit');
      await expect.poll(async()=>await select.locator('option').evaluateAll((options,id)=>options.some(option=>(option as HTMLOptionElement).value===id),priorId)).toBe(false);
      await expect(page.getByText('Existing text updated',{exact:true}).last()).toBeVisible();
      // Mixed source/donor text may be shown as separate inspector entries.
      // Verify each native commit with the actual downloaded PDF instead of
      // assuming that PDF.js combines the runs into a single displayed span.
      await page.getByRole('tab',{name:'File',exact:true}).click();
      const [saved]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save',exact:true}).click()]);
      const committed=new Uint8Array(await readFile((await saved.path())!));
      const currentStreams=await decodedPage(committed,0);
      expect(currentStreams.map(stream=>Buffer.from(stream).toString('latin1')).join('\n')).not.toContain('/PDFHubLayout');
      const reader=await getDocument({data:committed.slice()}).promise;
      try{
        const items=(await (await reader.getPage(1)).getTextContent({disableNormalization:true})).items;
        const row=items.filter(item=>'str' in item&&Math.abs(item.transform[5]-y(i))<0.01);
        const actual=row.map(item=>'str' in item?item.str:'').join('');
        if(actual!==expected[i]){
          // The line reporter does not retain attachment bodies in the CI evidence archive.
          await writeFile(testInfo.outputPath('local-font-failure-'+style+'-'+i+'.pdf'), committed);
          await writeFile(testInfo.outputPath('local-font-source-'+style+'.pdf'), bytes);
          await writeFile(testInfo.outputPath('local-font-extraction-'+style+'-'+i+'.json'), JSON.stringify({expected:expected[i],actual,items},null,2));
          await testInfo.attach('local-font-failure-'+style+'-'+i+'.pdf',{body:Buffer.from(committed),contentType:'application/pdf'});
          await testInfo.attach('local-font-source-'+style+'.pdf',{body:Buffer.from(bytes),contentType:'application/pdf'});
          await testInfo.attach('local-font-extraction-'+style+'-'+i+'.json',{body:JSON.stringify({expected:expected[i],actual,items}),contentType:'application/json'});
        }
        expect(actual).toBe(expected[i]);
      }finally{await reader.destroy();}
      expect(await decodedPage(committed,1)).toEqual(before);
      await page.getByRole('tab',{name:'Annotate',exact:true}).click();
    }
    await page.getByRole('tab',{name:'File',exact:true}).click();
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save',exact:true}).click()]);
    const final=new Uint8Array(await readFile((await download.path())!));
    await writeFile(testInfo.outputPath('local-font-final-'+style+'.pdf'),final);
    const read=await getDocument({data:final.slice()}).promise;
    try{
      const items=(await (await read.getPage(1)).getTextContent({disableNormalization:true})).items;
      for(let i=0;i<labels.length;i++){
        const row=items.filter(item=>'str' in item && Math.abs(item.transform[5]-y(i))<0.01);
        expect(row.map(item=>'str' in item?item.str:'').join('')).toBe(expected[i]);
      }
    }finally{await read.destroy();}
    expect(await decodedPage(final,1)).toEqual(before);
    const saved=await PDFDocument.load(final);
    const fonts=saved.getPage(0).node.Resources()!.lookup(PDFName.of('Font'),PDFDict);
    const aliases=fonts.keys().filter(key=>key.decodeText().startsWith('PDFHubEdit'));
    expect(aliases.length).toBeGreaterThan(0);
    for(const alias of aliases)expect(fonts.lookup(alias,PDFDict).get(PDFName.of('Subtype'))?.toString()).toBe('/Type0');
    // Removal must not invalidate the already saved PDF.
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('link',{name:'PDF fonts'}).click();
    await page.getByRole('button',{name:'Remove '+outline.postscriptName}).click();
    await expect(page.getByRole('button',{name:'Remove '+outline.postscriptName})).toHaveCount(0);
    await page.getByRole('button',{name:'Close settings'}).click();
    await open(final);
    await page.getByTitle('PDF text',{exact:true}).click();
    await expect(page.getByTestId('existing-text-span-select').locator('option').filter({hasText:labels[0]}).first()).toBeAttached();
    await expect(page.getByTestId('existing-text-span-select').locator('option').filter({hasText:new RegExp('^'+characters[0]+'(?:\\s|$)')}).first()).toBeAttached();
  });
}

test('locally imported exact face is used for physical Word measurement and released',async({page})=>{
  const full=await readFile(fontPath('Regular')),outline=fontkit.create(full);
  const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit);
  const font=await pdf.embedFont(full,{subset:true,customName:outline.postscriptName});
  const p=pdf.addPage([612,792]);p.drawText('Measured local font source',{font,x:72,y:700,size:12});
  await stubNativeFilePickers(page);
  // Observe the real native FontFaceSet calls; never replace their behavior.
  await page.addInitScript(()=>{
    const events:string[]=[];Object.assign(window,{__localFontMeasurementEvents:events});
    const proto=FontFaceSet.prototype,add=proto.add,remove=proto.delete;
    proto.add=function(face){if(face.family.includes('DocPlaneLocal-'))events.push('add:'+face.family+':'+face.status);return add.call(this,face);};
    proto.delete=function(face){if(face.family.includes('DocPlaneLocal-'))events.push('delete:'+face.family);return remove.call(this,face);};
  });
  await page.goto('./');
  const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'Browse Files',exact:true}).click();
  await(await chooser).setFiles({name:'local-font-word.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('link',{name:'PDF fonts'}).click();
  await page.getByLabel('Choose local font files').setInputFiles(fontPath('Regular'));
  await page.getByRole('checkbox',{name:'I have permission to embed these fonts in editable PDFs.'}).check();
  await page.getByRole('button',{name:'Import fonts',exact:true}).click();
  await expect(page.getByRole('button',{name:'Remove '+outline.postscriptName})).toBeVisible();
  await page.getByRole('button',{name:'Close settings'}).click();
  await page.getByRole('button',{name:'OCR',exact:true}).click();await page.getByTestId('run-ocr-button').click();
  await expect(page.getByTestId('ocr-run-status')).toContainText('OCR complete.',{timeout:180000});
  await page.getByRole('radio',{name:'Source layout',exact:true}).check();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('ocr-export-docx-btn').click()]);
  const {default:JSZip}=await import('jszip');
  const zip=await JSZip.loadAsync(await readFile((await download.path())!)),xml=await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('Measured local font source');expect(xml).toMatch(/w:ascii="(?:IBM Plex Sans|IBMPlexSans)"/);expect(xml).not.toContain('DocPlaneLocal-');
  const evidence=await page.evaluate(()=>({events:(window as unknown as {__localFontMeasurementEvents:string[]}).__localFontMeasurementEvents,active:Array.from(document.fonts).filter(f=>f.family.includes('DocPlaneLocal-')).length}));
  const added=evidence.events.filter(e=>e.startsWith('add:'));expect(added.length).toBeGreaterThan(0);
  for(const event of added){expect(event.endsWith(':loaded')).toBe(true);expect(evidence.events).toContain(event.replace(/^add:/,'delete:').replace(/:loaded$/,''));}
  expect(evidence.active).toBe(0);
});
