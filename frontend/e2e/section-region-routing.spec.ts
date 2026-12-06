import { openCanvasAndMto } from './fixtures/enggTools';
import {expect,test} from '@playwright/test';
import {PDFDocument,rgb} from 'pdf-lib';
import { expandRegionTools, drawSourceRectangle,openPortRegion} from './fixtures/sourceRegionSelection';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

test('saved crops select Plan, ISO, Assembly Section and Pipe Cross-Section independently without altering the source PDF',async({page,browser})=>{
  await stubNativeFilePickers(page);
  const doc=await PDFDocument.create(),sheet=doc.addPage([500,400]),ink=rgb(0,0,0);
  sheet.drawLine({start:{x:45,y:300},end:{x:100,y:300},thickness:2,color:ink});
  sheet.drawLine({start:{x:150,y:280},end:{x:200,y:310},thickness:2,color:ink});
  for(const x of [80,94])sheet.drawLine({start:{x,y:110},end:{x,y:175},thickness:1,color:ink});
  // Two identical-looking pairs; only the one identified by the operator from
  // the source as a pipe cut is eligible. This guards against clean P&ID glyphs.
  for(const x of [270,410])for(const size of [24,17])sheet.drawCircle({x,y:300,size,borderWidth:.5,borderColor:ink});
  const original=Buffer.from(await doc.save());
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'section-mode-synthetic.pdf',mimeType:'application/pdf',buffer:original});
  const normal=page.getByRole('region',{name:'Normal PDF'});
  await expect(normal.locator('[data-page="1"] canvas').first()).toBeVisible();
  await openCanvasAndMto(page);
  const port=page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button',{name:'CAD Shapes',exact:true}).click();
  const regions=await openPortRegion(page,port);
  const work=page.getByRole('region',{name:'Engineering V3 workspace'});
  for(const [name,view,rect] of [
    ['Plan crop','plan',[30,70,115,130]],
    ['ISO crop','isometric',[135,70,210,140]],
    ['Assembly cut','assembly-section',[59,210,118,307]],
    ['Confirmed cut','section',[235,66,304,134]],
    ['Unconfirmed rings','section',[375,66,446,134]],
  ] as const){
    await drawSourceRectangle(page,regions,[...rect]);
    await regions.getByRole('textbox',{name:'Name',exact:true}).fill(name);
    await regions.getByRole('combobox',{name:'View',exact:true}).selectOption(view);
    await regions.getByRole('combobox',{name:'Purpose',exact:true}).selectOption('piping');
    await expandRegionTools(regions, 'Region options');
    await regions.getByRole('combobox',{name:'Representation',exact:true}).selectOption(view==='assembly-section'?'pipe-od':'centerline');
    if(name==='Confirmed cut')await regions.getByRole('checkbox',{name:/drawing identifies/}).check();
    await regions.getByRole('button',{name:'Save & open in Canvas V3',exact:true}).click();
    await expect(work.getByTestId('v3-engine-used')).toHaveAttribute('data-view',view);
    if(view==='assembly-section'){
      await expect(work.getByTestId('v3-engine-used')).toContainText('assembly-section-v3');
      await expect(work.getByRole('region',{name:'Assembly section evidence'})).toBeVisible();
      await expect(work.getByText('1 2D segments')).toBeVisible();
      await expect(work.getByRole('button',{name:'Export coordinates TSV'})).toHaveCount(0);
      await expect(work.getByRole('button',{name:'MTO',exact:true})).toHaveCount(0);
    }else if(view==='section'){
      const result=work.getByRole('region',{name:'Pipe cross-section results'});
      if(name==='Confirmed cut'){
        await expect(result).toContainText('Outer radius 24.000 pt');
        await expect(result).toContainText('Inner radius 17.000 pt');
      }else{
        await expect(result).toContainText('Identify this crop');
        await expect(result.getByRole('listitem')).toHaveCount(0);
      }
      await expect(work.getByRole('button',{name:'Export coordinates TSV'})).toHaveCount(0);
    }else{
      await expect(work.getByTestId('v3-engine-used')).toHaveAttribute('data-representation','centerline');
      await expect(work.getByText(/1 routes ·/)).toBeVisible();
    }
    await work.getByRole('button',{name:'Back to Source Regions'}).click();
  }
  const close=page.getByRole('button',{name:'Close Canvas & MTO',exact:true});
  if(await close.count())await close.click();
  await page.getByRole('tab',{name:'Write',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const {readFile}=await import('node:fs/promises'),{default:JSZip}=await import('jszip');
  const archive=await readFile(await download.path()),zip=await JSZip.loadAsync(archive);
  expect(Buffer.from(await zip.file('original.pdf')!.async('uint8array')).equals(original)).toBe(true);
  const {regions: saved}=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(saved.map((r:{name:string;view:string;recognition:{sectionCutConfirmed?:boolean}})=>[r.name,r.view,r.recognition.sectionCutConfirmed??false]))
    .toEqual(expect.arrayContaining([['Plan crop','plan',false],['ISO crop','isometric',false],['Assembly cut','assembly-section',false],['Confirmed cut','section',true],['Unconfirmed rings','section',false]]));
  const fresh=await browser.newContext();
  try{
    const reopened=await fresh.newPage();
    await stubNativeFilePickers(reopened);
    await reopened.goto('./');
    await reopened.getByRole('tab',{name:'Write',exact:true}).click();
    await reopened.getByLabel('Import editable Writer project or PDF').setInputFiles({name:'section-reopened.pdfhub.zip',mimeType:'application/zip',buffer:archive});
    await expect(reopened.locator('[data-page="1"] canvas').first()).toBeVisible({timeout:15000});
    const inspector=reopened.getByTestId('pdf-vector-port-panel');
    if(!(await inspector.isVisible()))await openCanvasAndMto(reopened);
    await inspector.getByRole('button',{name:'CAD Shapes',exact:true}).click();
    const reopenedRegions=await openPortRegion(reopened,inspector);
    const list=reopenedRegions.getByRole('list',{name:'Saved source regions'});
    await list.getByRole('button',{name:'Confirmed cut',exact:true}).click();
    await expect(reopenedRegions.getByRole('checkbox',{name:/drawing identifies/})).toBeChecked();
    await list.getByRole('button',{name:'Unconfirmed rings',exact:true}).click();
    await expect(reopenedRegions.getByRole('checkbox',{name:/drawing identifies/})).not.toBeChecked();
    await list.getByRole('button',{name:'Assembly cut',exact:true}).click();
    await expect(reopenedRegions.getByRole('combobox',{name:'View',exact:true})).toHaveValue('assembly-section');
    await expect(reopenedRegions.getByRole('checkbox',{name:/drawing identifies/})).toHaveCount(0);
    await list.getByRole('button',{name:'ISO crop',exact:true}).click();
    await expect(reopenedRegions.getByRole('combobox',{name:'View',exact:true})).toHaveValue('isometric');
  }finally{await fresh.close();}
});
