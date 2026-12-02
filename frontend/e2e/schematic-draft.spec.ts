import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function createPage(page: Page) {
  const source = await PDFDocument.create();
  const p = source.addPage([500,400]);
  p.drawLine({ start:{x:60,y:200},end:{x:440,y:200},thickness:2 });
  p.drawLine({ start:{x:250,y:40},end:{x:250,y:360},thickness:2,dashArray:[4,3] });
  p.drawText('NTS', { x:20, y:365, size:13 });
  await stubNativeFilePickers(page);
  await page.goto('/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({ name:'nts-schematic.pdf', mimeType:'application/pdf', buffer:Buffer.from(await source.save()) });
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByTitle('Takeoff',{exact:true}).click();
  const port = page.getByTestId('pdf-vector-port-panel');
  await port.getByRole('button',{name:'CAD Shapes',exact:true}).click();
  await port.getByTestId('port-page-vectors-btn').click();
  const preview = page.getByTestId('source-cad-preview');
  await preview.getByRole('button',{name:'Schematic',exact:true}).click();
  return { preview, controls:preview.getByTestId('schematic-draft'), canvas:preview.getByTestId('source-cad-canvas') };
}

test('explicit schematic markings separate crossing process and signal lines',async({page})=>{
  const {preview,controls,canvas} = await createPage(page);
  const click = async (x:number,y:number) => {
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Missing schematic reference viewport');
    const s = Math.min(box.width/500,box.height/400);
    await canvas.click({position:{x:x*s,y:y*s}});
  };
  await expect(controls.getByTestId('schematic-summary')).toContainText('0 symbols');
  for (const [kind,label,x,y] of [['off-page','Supply',60,200],['valve','V-1',440,200],['instrument','I-1',250,40],['equipment','Panel',250,360]] as const) {
    await controls.getByRole('combobox',{name:'Schematic symbol type'}).selectOption(kind);
    await controls.getByRole('textbox',{name:'Schematic symbol label'}).fill(label);
    await controls.getByRole('button',{name:'Place symbol'}).click();
    await click(x,y);
  }
  const link = async (kind:string,from:string,to:string,trace:boolean) => {
    await controls.getByRole('combobox',{name:'Schematic link type'}).selectOption(kind);
    await controls.getByRole('combobox',{name:'First schematic symbol'}).selectOption({label:from});
    await controls.getByRole('combobox',{name:'Second schematic symbol'}).selectOption({label:to});
    if(trace){
      await controls.getByRole('button',{name:'Trace bends'}).click();
      await click(250,200); // Crossing is a waypoint, not a junction.
    }
    await controls.getByRole('button',{name:'Confirm link'}).click();
  };
  await link('process','Supply (off-page)','V-1 (valve)',false);
  await link('signal','I-1 (instrument)','Panel (equipment)',true);
  await expect(controls.getByTestId('schematic-summary')).toHaveText('4 symbols · 1 process link (1 group) · 1 signal link (1 group) · 1 unresolved off-page connector');
  await controls.getByText('Review logical links').click();
  await expect(controls.getByTestId('schematic-link-list').getByText('Signal: I-1 ↔ Panel (1 waypoint)')).toBeVisible();
  await expect(controls.getByTestId('schematic-link-list').getByText('Process: Supply ↔ V-1 (0 waypoints)')).toBeVisible();
  await preview.getByRole('button',{name:'PDF reference',exact:true}).click();
  await preview.getByRole('button',{name:'Schematic',exact:true}).click();
  await expect(controls.getByTestId('schematic-summary')).toContainText('4 symbols');
  await controls.getByRole('button',{name:'Undo schematic action'}).click();
  await expect(controls.getByTestId('schematic-summary')).toContainText('1 process link (1 group) · 0 signal links (0 groups)');
  await page.getByRole('button',{name:'Return to 2D'}).click();
  await expect(page.locator('[data-annotation-type="line"]')).toHaveCount(0);
});
