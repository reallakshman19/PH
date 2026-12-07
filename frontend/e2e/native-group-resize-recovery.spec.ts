import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString, StandardFonts } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

const name=PDFName.of;
const entries=new Map([
  ['native-scalable',{rect:[100,450,189.123,492.417], angle:0}],
  ['native-foreign',{rect:[335,450,430,498], angle:45}],
]);

async function fixture() {
  const pdf=await PDFDocument.create();
  const sheet=pdf.addPage([612,792]);
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  const refs=[];
  for(const [id,{rect,angle}] of entries) {
    const ap=pdf.context.register(pdf.context.flateStream(
      'q 0.1 0.5 0.2 rg 0 0 90 42 re f BT /F1 10 Tf 5 15 Td (Original source appearance) Tj ET Q',
      {Type:'XObject',Subtype:'Form',BBox:[0,0,90,42],Resources:{Font:{F1:font.ref}}}
    ));
    refs.push(pdf.context.register(pdf.context.obj({
      Type:'Annot',Subtype:'FreeText',NM:PDFString.of(id),P:sheet.ref,Rect:rect,
      ...(angle?{Rotate:angle}:{}),Contents:PDFString.of(id),RC:PDFString.of('<body><p>Original source appearance</p></body>'),
      DA:PDFString.of('/Helv 10 Tf 0 g'),AP:{N:ap},
    })));
  }
  sheet.node.set(name('Annots'),pdf.context.obj(refs));
  return new Uint8Array(await pdf.save());
}

async function inspect(bytes:Uint8Array) {
  const doc=await PDFDocument.load(bytes);
  const array=doc.getPage(0).node.lookup(name('Annots'),PDFArray);
  return new Map(array.asArray().map(ref=>{
    const font=doc.context.lookup(ref,PDFDict);
    const ap=font.lookup(name('AP'),PDFDict).lookup(name('N'),PDFRawStream);
    return [font.lookup(name('NM'),PDFString).decodeText(),{
      rect:font.lookup(name('Rect'),PDFArray).asArray().map(n=>doc.context.lookup(n,PDFNumber).asNumber()),
      angle:font.lookupMaybe(name('Rotate'),PDFNumber)?.asNumber()??0,
      rich:font.lookup(name('RC'),PDFString).decodeText(),
      ap:Array.from(decodePDFRawStream(ap).decode()),
    }] as const;
  }));
}

test('group resize saves the exact native scale and retains an imported 45 degree member with an advisory',async({page})=>{
  await page.setViewportSize({width:1440,height:950});
  await stubNativeFilePickers(page);
  const input=await fixture(),before=await inspect(input);
  await page.goto('./');
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files',exact:true}).click()]);
  await picker.setFiles({name:'native-group-resize.pdf',mimeType:'application/pdf',buffer:Buffer.from(input)});
  const native=(id:string)=>page.locator(`[data-native-annotation-id="${id}"] [data-native-annotation-hit-target]`);
  await native('native-scalable').click();
  await native('native-foreign').click({modifiers:['Control']});
  const resize=page.getByRole('button',{name:'Resize selection',exact:true});
  await expect(resize).toBeVisible();
  await page.getByText('Scale (%)',{exact:true}).locator('..').getByRole('spinbutton').fill('133.3');
  await resize.click();
  await expect(page.getByText(/1\/2 changed.*1 original native text item/)).toBeVisible();

  await page.getByRole('tab',{name:'File',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save',exact:true}).click()]);
  expect(download.suggestedFilename()).not.toContain('warnings');
  const after=await inspect(new Uint8Array(await readFile((await download.path())!)));
  expect(after.get('native-foreign')).toEqual(before.get('native-foreign'));
  const a=before.get('native-scalable')!,b=after.get('native-scalable')!;
  expect((b.rect[2]-b.rect[0])/(a.rect[2]-a.rect[0])).toBeCloseTo(1.333,6);
  expect((b.rect[3]-b.rect[1])/(a.rect[3]-a.rect[1])).toBeCloseTo(1.333,6);
  expect(b.rich).toBe(a.rich);
  expect(b.ap).toEqual(a.ap);
});
