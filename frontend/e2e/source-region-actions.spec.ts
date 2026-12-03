import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { drawSourceRectangle, openPortRegion } from './fixtures/sourceRegionSelection';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('MTO Port Region uses the source rectangle, enables draft actions, and runs OCR in the left pane', async ({page})=>{
  await page.setViewportSize({width:1780,height:1180});
  await stubNativeFilePickers(page);
  const input=await PDFDocument.create();
  input.addPage([500,400]).drawText('NORMAL PDF PAGE ONE');
  const sheet=input.addPage([500,400]);
  sheet.drawText('READ 18.5 kN',{x:65,y:310,size:16});
  sheet.drawText('OUTSIDE OCR',{x:340,y:310,size:16});
  const draw=(x:number,right:number,y:number)=>sheet.drawLine({start:{x,y},end:{x:right,y},thickness:1,color:rgb(0,0,0)});
  draw(60,125,260);draw(135,185,260);draw(155,310,237);draw(340,450,260);
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'selected-region.pdf',mimeType:'application/pdf',buffer:Buffer.from(await input.save())});
  const normal=page.getByRole('region',{name:'Normal PDF'});
  const nav=page.locator('input[inputmode="numeric"][aria-label^="Page "]').first();
  await expect(normal.locator('[data-page="1"] canvas').first()).toBeVisible();
  await normal.getByRole('button',{name:'Open Canvas & MTO'}).click();
  await page.getByTestId('pdf-vector-port-panel').getByRole('button',{name:'CAD Shapes',exact:true}).click();
  const region=await openPortRegion(page,page.getByTestId('pdf-vector-port-panel'));
  await region.getByRole('button',{name:'Next source page'}).click();
  await expect(region.getByLabel('Read-only PDF source page 2')).toBeVisible();
  const button=(name:string)=>region.getByRole('button',{name,exact:true});

  await drawSourceRectangle(page,region,[45,64,207,188]);
  await expect(button('Preview CAD Shapes')).toBeEnabled();
  await expect(button('Preview OCR')).toBeEnabled();
  await expect(button('Perform OCR')).toBeEnabled();
  await expect(button('Port selection/region')).toBeEnabled();
  await expect(button('Remove region')).toBeEnabled();
  await expect(button('Save region')).toBeDisabled();
  await expect(button('Preview NTS Pipe Runs')).toBeDisabled();
  await expect(region).toContainText('Mark this region Not to scale');
  await region.getByLabel('View',{exact:true}).selectOption('plan');
  await region.getByLabel('Scale',{exact:true}).selectOption('nts');
  await region.getByLabel('Lines represent').selectOption('centerline');
  await expect(button('Preview NTS Pipe Runs')).toBeEnabled();

  await button('Preview CAD Shapes').click();
  const preview=page.getByRole('region',{name:'Guided CAD preview'});
  await expect(preview.getByTestId('source-cad-count')).toHaveText('Page 2 region: 2 source paths');
  await preview.getByRole('button',{name:'Back to Source Regions'}).click();
  await button('Preview NTS Pipe Runs').click();
  const nts=page.getByRole('region',{name:'Guided NTS pipe preview'});
  await expect(nts.getByLabel('Sheet tolerance (mm)')).toHaveValue('6');
  await nts.getByLabel('Sheet tolerance (mm)').fill('7.5');
  await nts.getByRole('button',{name:'Recheck gaps'}).click();
  await expect(nts.getByRole('status')).toContainText('at 7.5 sheet mm');
  await nts.getByRole('button',{name:'Back to Source Regions'}).click();

  await button('Perform OCR').click();
  const review=page.getByRole('region',{name:'Source region OCR review'});
  await expect(review.getByTestId('guided-region-ocr-text')).toHaveText('READ 18.5 kN',{timeout:20000});
  await expect(review.getByRole('button',{name:'Back to OCR tools'})).toBeVisible();
  await expect(region).toBeVisible();
  await expect(nav).toHaveValue('1');
  await review.getByRole('button',{name:'Back to OCR tools'}).click();

  await button('Port selection/region').click();
  const canvas=page.getByTestId('workspace-3d-canvas-container');
  await expect(canvas.getByTestId('source-cad-count')).toHaveText('Page 2 region: 2 source paths');
  await expect(canvas.getByTestId('source-cad-receipt')).toContainText('1 crossing boundary and withheld');
  await expect(nav).toHaveValue('1');
  await expect(normal.locator('[data-annotation-type]')).toHaveCount(0);

  await page.getByRole('button',{name:'Source Regions',exact:true}).click();
  await expect(button('Port selection/region')).toBeEnabled();
  await button('Remove region').click();
  await expect(region.getByRole('status').filter({hasText:'Rectangle discarded.'})).toBeVisible();
  await expect(region.getByRole('list',{name:'Saved source regions'})).toHaveCount(0);
});
