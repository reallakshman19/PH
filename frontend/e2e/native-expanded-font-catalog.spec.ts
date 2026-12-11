import { expect,test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument,PDFDict,PDFName,PDFArray,PDFRawStream,decodePDFRawStream,StandardFonts } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';
import { BUNDLED_PDF_FAMILIES } from '../src/core/pdf-fonts/fontCatalogMetadata';

test.use({serviceWorkers:'block',viewport:{width:1440,height:1000}});
const cases=[
  {id:'NotoSansMath',label:'Noto Sans Math',suffix:'⨌⨂⟂'},
  {id:'NotoSansSymbols2',label:'Noto Sans Symbols 2',suffix:'⎔🞄'},
];
const key=PDFName.of;
async function decodedStreams(bytes:Uint8Array,index:number){
  const doc=await PDFDocument.load(bytes),page=doc.getPage(index),contents=page.node.lookup(key('Contents'));
  const entries=contents instanceof PDFArray?contents.asArray():[page.node.get(key('Contents'))!];
  return entries.map(ref=>Array.from(decodePDFRawStream(doc.context.lookup(ref,PDFRawStream)).decode()));
}
for(const entry of cases){
  test('lazy '+entry.label+' fallback uses actual licensed outlines and survives save',async({page})=>{
    const assetRequests:string[]=[];
    page.on('request',request=>{
      const url=new URL(request.url());
      // Vite's ?import&url request is a JavaScript module exporting an asset URL, not a font binary.
      if (/\/assets\/.*\.(ttf|otf)$/i.test(url.pathname) && !url.searchParams.has('import')) assetRequests.push(request.url());
    });
    const source='ENGINEERING LABEL';
    const doc=await PDFDocument.create();
    const font=await doc.embedFont(StandardFonts.Helvetica);
    const first=doc.addPage([612,792]),second=doc.addPage([612,792]);
    first.drawText(source,{font,x:72,y:700,size:14});
    second.drawText('UNAFFECTED CONTROL',{font,x:72,y:700,size:14});
    const bytes=await doc.save();
    await stubNativeFilePickers(page);
    const open=async(input:Uint8Array)=>{
      await page.goto('./');
      const chooser=page.waitForEvent('filechooser');
      await page.getByRole('button',{name:'Browse Files',exact:true}).click();
      await (await chooser).setFiles({name:'expanded-font.pdf',mimeType:'application/pdf',buffer:Buffer.from(input)});
    };
    await open(bytes);
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('link',{name:'PDF fonts'}).click();
    const faces=BUNDLED_PDF_FAMILIES.reduce((n,f)=>n+f.styles.length,0);
    await expect(page.getByText('3 standard families and '+BUNDLED_PDF_FAMILIES.length+' embeddable families ('+faces+' bundled faces). Font files load on demand.',{exact:true})).toBeVisible();
    await page.getByLabel('Preferred bundled substitute').selectOption(entry.id);
    await page.getByRole('button',{name:'Close settings'}).click();
    await open(bytes);
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('link',{name:'PDF fonts'}).click();
    await expect(page.getByLabel('Preferred bundled substitute')).toHaveValue(entry.id);
    await page.getByRole('button',{name:'Close settings'}).click();
    expect(assetRequests.filter(url=>url.includes(entry.id))).toHaveLength(0);

    await page.getByTitle('PDF text',{exact:true}).click();
    const select=page.getByTestId('existing-text-span-select');
    const option=select.locator('option').filter({hasText:source});
    await expect(option).toHaveCount(1);
    await select.selectOption((await option.getAttribute('value'))!);
    await page.getByTestId('existing-text-replacement-input').fill(source+entry.suffix);
    await page.getByTestId('existing-text-check-btn').click();
    await expect(page.getByText('Missing glyphs use bundled font '+entry.label+' (Regular).',{exact:false}).first()).toBeVisible();
    await page.getByTestId('existing-text-apply-btn').click();
    await expect(page.getByText('Existing text updated',{exact:true}).last()).toBeVisible();
    expect(assetRequests.some(url=>url.includes(entry.id+'-Regular'))).toBe(true);
    await page.getByRole('tab',{name:'File',exact:true}).click();
    const [saved]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save',exact:true}).click()]);
    const final=new Uint8Array(await readFile((await saved.path())!));
    const parsed=await PDFDocument.load(final);
    const fonts=parsed.getPage(0).node.Resources()!.lookup(key('Font'),PDFDict);
    const alias=fonts.keys().find(name=>name.decodeText().startsWith('PDFHubEdit'));
    expect(alias).toBeDefined();
    const root=fonts.lookup(alias!,PDFDict);
    expect(root.get(key('Subtype'))?.toString()).toBe('/Type0');
    const child=root.lookup(key('DescendantFonts'),PDFArray).lookup(0,PDFDict);
    const descriptor=child.lookup(key('FontDescriptor'),PDFDict);
    const stream=descriptor.lookup(key('FontFile2'),PDFRawStream);
    const embedded=fontkit.create(decodePDFRawStream(stream).decode());
    // The actual subset can strip optional names. Its nonzero outlines
    // and PDF.js readback are independent checks of the stored font.
    expect(embedded.numGlyphs).toBeGreaterThan(1);
    expect(await decodedStreams(final,1)).toEqual(await decodedStreams(bytes,1));
    const reader=await getDocument({data:final.slice()}).promise;
    try{
      const items=(await (await reader.getPage(1)).getTextContent()).items;
      expect(items.flatMap(item=>'str' in item?[item.str]:[]).join('')).toBe(source+entry.suffix);
      const original=items.find(item=>'str' in item&&item.str===source);
      expect(original&&'transform' in original?original.transform.slice(4):null).toEqual([72,700]);
    }finally{await reader.destroy();}
    await open(final);
    await expect(page.locator('[data-page="1"]')).toBeVisible();
  });
}
