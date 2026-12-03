import {expect,test,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

async function chooseBoth(page:Page){
  await page.setViewportSize({width:1550,height:1050});
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('button',{name:'Try Source Regions sample'}).click();
  const pane=page.getByRole('region',{name:'Source Regions',exact:true});
  await pane.getByRole('tab',{name:'OCR',exact:true}).click();
  await pane.getByRole('button',{name:'Batch OCR review'}).click({timeout:20000});
  const batch=page.getByRole('region',{name:'Batch OCR review',exact:true});
  await batch.getByRole('checkbox',{name:/Practice scanned readings/}).check();
  await batch.getByRole('checkbox',{name:/Practice pipe centerline/}).check();
  return {batch,results:batch.getByRole('region',{name:'Batch results'})};
}

test('batch OCR reviews regions across pages without writing to the PDF or project',async({page})=>{
  test.setTimeout(115000);
  const {batch,results}=await chooseBoth(page);
  await batch.getByRole('button',{name:'Run selected regions'}).click();
  await expect(results.getByRole('status')).toHaveText('2 of 2 finished',{timeout:95000});
  await results.getByRole('checkbox',{name:'Show only results needing review'}).check();
  await expect(results.getByRole('button',{name:'Review Practice pipe centerline'})).toHaveCount(0);
  await results.getByRole('button',{name:'Review Practice scanned readings'}).click();
  const cell=results.getByRole('button',{name:'Row 2, column 2'});
  await expect(cell).toContainText('OCR: 18.5');
  await cell.click();
  await expect(results.locator('svg rect')).toHaveCount(1);
  const pdf=page.getByRole('region',{name:'Normal PDF'});
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);
  await expect(page.locator('input[inputmode="numeric"][aria-label^="Page "]').first()).toHaveValue('1');
  await page.getByRole('tab',{name:'Write'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  expect(zip.file('ocr/manifest.json')).toBeNull();
  const engineering=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(engineering.objects).toEqual([]);
  expect(engineering.regions).toHaveLength(2);
});

test('cancelling a batch keeps completed previews and stops the active table read',async({page})=>{
  const {batch,results}=await chooseBoth(page);
  let unblock:()=>void=()=>{};
  const hold=new Promise<void>(resolve=>{unblock=resolve;});
  await page.context().route(/verifiedTableWorker-[\w-]+\.js/,async route=>{
    await hold;
    await route.continue().catch(()=>undefined);
  });
  try{
    await batch.getByRole('button',{name:'Run selected regions'}).click();
    await expect(results.getByRole('button',{name:'Review Practice pipe centerline'})).toBeVisible({timeout:20000});
    await expect(results.getByText('Reading',{exact:true})).toBeVisible();
    await batch.getByRole('button',{name:'Cancel batch'}).click();
    await expect(results.getByText('Cancelled',{exact:true})).toBeVisible();
    await expect(results.getByRole('button',{name:'Review Practice scanned readings'})).toHaveCount(0);
    await results.getByRole('button',{name:'Review Practice pipe centerline'}).click();
    await expect(results.getByTestId('guided-region-ocr-text')).toContainText('A');
  }finally{unblock();}
});
