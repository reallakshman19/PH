import { expect, test } from '@playwright/test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';
import { editableCopyAction } from './fixtures/fileRecovery';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({viewport:{width:1440,height:1050},serviceWorkers:'block'});
const patterns=['direct','nested','affine'] as const;
const ops=['apply','delete','move','resize'] as const;
async function fixture(pattern:typeof patterns[number]){
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Courier);
  const leaf=doc.context.register(doc.context.flateStream(
    'BT /F 12 Tf 1 0 0 1 20 140 Tm (AB CD) Tj ( EF GH) Tj 1 0 0 1 20 80 Tm (CONTROL Z) Tj ET\n',
    {Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,360,180],Resources:{Font:{F:font.ref}}}));
  const parent=pattern==='direct'?leaf:doc.context.register(doc.context.flateStream('/Inner Do\n',{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,450,250],Resources:{XObject:{Inner:leaf}},
    Matrix:pattern==='affine'?[.9,.2,.1,1.1,10,12]:[1,0,0,1,10,5]}));
  const stream=doc.context.register(doc.context.flateStream('q 1 0 0 1 60 470 cm /Outer Do Q\nq 1 0 0 1 60 100 cm /Outer Do Q\n'));
  const resources=doc.context.register(doc.context.obj({XObject:{Outer:parent}}));
  for(let i=0;i<2;i++){const p=doc.addPage([800,800]);p.node.set(PDFName.of('Contents'),stream);p.node.set(PDFName.of('Resources'),resources);}
  return doc.save();
}
async function inspect(data:Uint8Array,p:number){
  const doc=await getDocument({data:data.slice(),useSystemFonts:true}).promise;
  try{return (await (await doc.getPage(p)).getTextContent()).items.flatMap(i=>'str'in i&&i.str.trim()?[{text:i.str,transform:i.transform,width:i.width}]:[]);}
  finally{await doc.destroy();}
}
const normalize=(s:string)=>s.replace(/\s/g,'');
type Reading=Awaited<ReturnType<typeof inspect>>[number];
/** PDF.js can split a physical Tj reading into multiple items (CONTROL, Z).
 * Require a unique exact contiguous reading, then compare ALL original
 * fragments and transforms. Never allow an undefined/undefined comparison. */
function controlReading(items:Reading[]){
 const found:Reading[][]=[];
 for(let i=0;i<items.length;i++){
  let text='';
  for(let j=i;j<items.length;j++){
   text+=normalize(items[j].text);
   if(!'CONTROLZ'.startsWith(text))break;
   if(text==='CONTROLZ'){found.push(items.slice(i,j+1));break;}
  }
 }
 expect(found).toHaveLength(1);
 return found[0];
}
function baselineSpread(items:Reading[],reference:Reading){
 const [a,b]=reference.transform,n=Math.hypot(a,b);
 const positions=items.map(item=>(a*item.transform[5]-b*item.transform[4])/n);
 return Math.max(...positions)-Math.min(...positions);
}
for(const pattern of patterns)for(const operation of ops){
  test(`scoped Form row ${pattern}: ${operation} survives actual editable PDF publication`,async({page})=>{
    const bytes=await fixture(pattern),prior=await inspect(bytes,1);
    await stubNativeFilePickers(page);await page.goto('./');
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files',exact:true}).click()]);
    await chooser.setFiles({name:`${pattern}-row.pdf`,mimeType:'application/pdf',buffer:Buffer.from(bytes)});
    await page.getByTitle('PDF text',{exact:true}).click();
    const select=page.getByTestId('existing-text-span-select');
    const rows=select.locator('option[value^="existing-text:row:"]').filter({hasText:'AB CD EF GH'});
    await expect(rows).toHaveCount(2);
    const rowId=(await rows.first().getAttribute('value'))!;
    await select.selectOption(rowId);
    await expect(page.getByTitle('Undo',{exact:true})).toBeDisabled();
    if(operation==='apply'){
      await page.getByTestId('existing-text-replacement-input').fill('BA DC FE HG');
      await page.getByTestId('existing-text-check-btn').click();
      await expect(page.getByText('Native replacement available',{exact:true})).toBeVisible();
      await page.getByTestId('existing-text-apply-btn').click();
      await expect(select.locator('option[value^="existing-text:row:"]').filter({hasText:'BA DC FE HG'})).toHaveCount(1);
      await expect(page.getByText('Editable correction saved',{exact:true})).toHaveCount(0);
    }else if(operation==='delete'){
      await page.getByTestId('existing-text-delete-btn').click();
      await expect(page.getByText('Existing text deleted',{exact:true})).toBeVisible();
      await expect(rows).toHaveCount(1);
    }else{
      const surface=page.locator('[data-page="1"]');
      const target=surface.getByTestId(operation==='move'?'frame-drag-body':'frame-resize-east');
      await expect(target).toBeVisible();
      // The actual resize handle must receive the pointer. A wrapped floating
      // action bar previously covered its center and dispatched Move instead.
      if(operation==='resize'){
        const actionBar=surface.getByTestId('frame-action-bar');
        await expect(actionBar).toBeVisible();
        await expect.poll(async()=>target.evaluate(el=>{
          const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          const bar=el.parentElement?.querySelector('[data-testid="frame-action-bar"]')?.getBoundingClientRect();
          const frame=el.parentElement?.getBoundingClientRect();
          return !!hit&&el.contains(hit)&&!!bar&&!!frame&&bar.bottom<=frame.top+1;
        })).toBe(true);
      }
      const box=(await target.boundingBox())!,pg=(await surface.boundingBox())!;
      const scale=pg.width/800,x=box.x+box.width/2,y=box.y+box.height/2;
      const baseline=pattern==='affine'?[.9/Math.hypot(.9,.2),.2/Math.hypot(.9,.2)]:[1,0];
      await page.mouse.move(x,y);await page.mouse.down();
      if(operation==='move')await page.mouse.move(x+12*scale,y,{steps:10});
      else await page.mouse.move(x-38*scale*baseline[0],y+38*scale*baseline[1],{steps:10});
      await page.mouse.up();
      await expect(page.getByText(operation==='move'?'Text frame moved':'Text frame resized',{exact:true})).toBeVisible();
      if(operation==='resize')await expect(page.getByText('Text frame moved',{exact:true})).toHaveCount(0);
    }
    await expect(page.getByTitle('Undo',{exact:true})).toBeEnabled();
    await page.getByRole('tab',{name:'File',exact:true}).click();
    const [download]=await Promise.all([page.waitForEvent('download'),(await editableCopyAction(page)).click()]);
    const output=new Uint8Array(await readFile((await download.path())!)),actual=await inspect(output,1);
    expect(await inspect(output,2)).toEqual(await inspect(bytes,2));
    expect(actual.filter(i=>i.transform[5]<350)).toEqual(prior.filter(i=>i.transform[5]<350));
    const top=actual.filter(i=>i.transform[5]>350);
    // Identify the untouched control from the original extractor output, not
    // a guessed PDF.js whitespace representation. Require exactly one control
    // on each invocation and exact text AND transform equality after editing.
    const originalControls=controlReading(prior.filter(i=>i.transform[5]>350));
    const actualControls=controlReading(top);
    expect(actualControls).toEqual(originalControls);
    const edited=top.filter(i=>!actualControls.includes(i));
    const text=normalize(edited.map(i=>i.text).join(''));
    expect(text).toBe(operation==='apply'?'BADCFEHG':operation==='delete'?'':'ABCDEFGH');
    if(operation==='move'){
      const original=prior.find(i=>i.transform[5]>350&&!originalControls.includes(i))!;
      expect(edited[0].transform[4]-original.transform[4]).toBeCloseTo(12,0);
      expect(edited[0].transform[5]-original.transform[5]).toBeCloseTo(0,0);
    }
    if(operation==='resize'){
      const original=prior.filter(i=>i.transform[5]>350&&!originalControls.includes(i));
      expect(edited.length).toBeGreaterThan(1);
      expect(baselineSpread(edited,original[0])).toBeGreaterThan(baselineSpread(original,original[0])+1);
    }
  });
}
