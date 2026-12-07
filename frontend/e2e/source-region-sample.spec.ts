import { expandRegionTools } from './fixtures/sourceRegionSelection';
import { expect,test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test('the practice project opens without upload and guides CAD and scanned-table OCR',async({page})=>{
  test.setTimeout(120000);
  await page.setViewportSize({width:1550,height:1050});
  await stubNativeFilePickers(page);
  await page.goto('./');
  const origin=new URL(page.url()).origin;
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin===origin||['blob:','data:'].includes(url.protocol)?route.continue():route.abort();
  });
  let pickers=0;
  page.on('filechooser',()=>{pickers+=1;});
  await page.getByRole('button',{name:'Try Source Regions sample'}).click();
  const pdf=page.getByRole('region',{name:'Normal PDF'});
  await expect(page.getByRole('region',{name:'Canvas V3 workspace',exact:true})).toBeVisible({timeout:20000});
  await expect(pdf).toBeHidden();
  expect(pickers).toBe(0);
  await expect(page.getByRole('button',{name:'Try Source Regions sample'})).toHaveCount(0);
  const guide=page.getByRole('region',{name:'Practice project guide'});
  const engineering=page.getByRole('region',{name:'Canvas V3 workspace'});
  await guide.getByRole('button',{name:'1. Select drawing region'}).click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(regions.getByLabel('Name',{exact:true})).toHaveValue('Practice pipe centerline');
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Preview CAD Shapes'}).click();
  await expect(page.getByTestId('source-cad-count')).toHaveText('Page 1 region: 2 source paths');
  await page.getByRole('region',{name:'Guided CAD preview'}).getByRole('button',{name:'Back to Source Regions'}).click();
  await expandRegionTools(regions, 'More canvas tools');
  await regions.getByRole('button',{name:'Preview NTS Pipe Runs'}).click();
  const nts=page.getByRole('region',{name:'Guided NTS pipe preview'});
  await expect(nts.getByRole('status')).toContainText('1 gap proposal for review at 6 sheet mm');
  await nts.getByRole('button',{name:'Back to Source Regions'}).click();
  await guide.getByRole('button',{name:'2. Select scanned table'}).click();
  await expect(regions.getByLabel('Read-only PDF source page 2')).toBeVisible();
  await expect(regions.getByLabel('Name',{exact:true})).toHaveValue('Practice scanned readings');
  await expect(regions.getByLabel('Read as')).toHaveValue('ruled-table');
  await regions.getByRole('button',{name:'Recognize area'}).click();
  const ocr=engineering.getByRole('region',{name:'Source region OCR review'});
  const grid=ocr.getByRole('table',{name:'Region table candidates'});
  await expect(grid.locator('tr')).toHaveCount(4,{timeout:90000});
  const cell=grid.getByRole('button',{name:'Row 2, column 2'});
  await expect(cell).toContainText('OCR: 18.5');
  await expect(cell).not.toContainText('PDF:');
  await expect(pdf.locator('[data-annotation-type]')).toHaveCount(0);
  // The guided sample changes its own source-page selection only.
  await expect(page.locator('input[inputmode="numeric"][aria-label^="Page "]').first()).toHaveValue('1');
  await engineering.getByRole('button',{name:'Back to PDF',exact:true}).click();
  await expect(pdf.locator('[data-page="1"] canvas').first()).toBeVisible();
  await page.getByRole('tab',{name:'Write'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save Project',exact:true}).click()]);
  const zip=await JSZip.loadAsync(await readFile((await download.path())!));
  const source=await PDFDocument.load(await zip.file('original.pdf')!.async('nodebuffer'));
  expect(source.getPageCount()).toBe(2);
  const data=JSON.parse(await zip.file('engineering.json')!.async('text'));
  expect(data.objects).toEqual([]);
  expect(data.calibrations).toEqual({});
  expect(data.regions).toMatchObject([
    {name:'Practice pipe centerline',pageNumber:1,scale:'nts'},
    {name:'Practice scanned readings',pageNumber:2,ocrProfile:'ruled-table'},
  ]);
});

test('phone-width practice guide makes both premarked regions reachable',async({page})=>{
  await page.setViewportSize({width:393,height:852});
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('button',{name:'Try Source Regions sample'}).click();
  const guide=page.getByRole('region',{name:'Practice project guide'});
  await guide.getByRole('button',{name:'1. Select drawing region'}).click({timeout:20000});
  const pane=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(pane.getByLabel('Name',{exact:true})).toHaveValue('Practice pipe centerline');
  await guide.getByRole('button',{name:'2. Select scanned table'}).click();
  await expect(pane.getByLabel('Read-only PDF source page 2')).toBeVisible();
  await expect(pane.getByRole('button',{name:'Recognize area'})).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
