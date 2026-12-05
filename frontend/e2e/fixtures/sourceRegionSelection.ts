import { expect, type Locator, type Page } from '@playwright/test';

export async function openPortRegion(page:Page, takeoff:Locator) {
  const entry = takeoff.getByTestId('port-region-vectors-btn');
  await expect(entry).toHaveText('Choose PDF region');
  await entry.click();
  const regions=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(regions.getByTestId('source-region-page')).toBeVisible();
  await expect(page.getByRole('region',{name:'Normal PDF'}).getByTestId('vector-roi-capture-layer')).toHaveCount(0);
  return regions;
}

export async function drawSourceRectangle(page:Page,regions:Locator,[x1,y1,x2,y2]:number[],[width,height]=[500,400]) {
  await regions.getByRole('button',{name:'Draw new region',exact:true}).click();
  const raster=regions.getByTestId('source-region-page');
  await raster.scrollIntoViewIfNeeded();
  const box=await raster.boundingBox();
  if(!box)throw new Error('Source Regions raster not available.');
  await page.mouse.move(box.x+box.width*x1/width,box.y+box.height*y1/height);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*x2/width,box.y+box.height*y2/height,{steps:6});
  await page.mouse.up();
}

export async function expandRegionTools(scope: Locator, name: 'More canvas tools' | 'Region options' | 'Batch actions') {
  const summary = scope.locator('summary').filter({ hasText: new RegExp('^' + name + '(?: |$)') });
  if (!await summary.locator('..').evaluate((details: HTMLDetailsElement) => details.open)) await summary.click();
}
