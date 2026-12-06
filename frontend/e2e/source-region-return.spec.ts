import { expandRegionTools } from './fixtures/sourceRegionSelection';
import {expect,test,type Locator,type Page} from '@playwright/test';
import {stubNativeFilePickers} from './fixtures/stubNativeFilePickers';

async function openDrawing(page:Page){
  await page.setViewportSize({width:1550,height:1050});
  await stubNativeFilePickers(page);
  await page.goto('./');
  await page.getByRole('button',{name:'Try Source Regions sample'}).click();
  const guide=page.getByRole('region',{name:'Practice project guide'});
  await guide.getByRole('button',{name:'1. Select drawing region'}).click({timeout:20000});
  const source=page.getByRole('region',{name:'Source Regions',exact:true});
  await expect(source.getByLabel('Name',{exact:true})).toHaveValue('Practice pipe centerline');
  return source;
}

async function pixels(source:Locator){
  return source.getByTestId('source-region-page').locator('canvas').evaluate(async(canvas:HTMLCanvasElement)=>{
    const pixels=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
    const sha=new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(pixels)));
    return {hash:Array.from(sha,n=>n.toString(16).padStart(2,'0')).join(''),alpha:pixels[3],width:canvas.width,height:canvas.height};
  });
}

async function checkDrawing(source:Locator,before:Awaited<ReturnType<typeof pixels>>){
  await expect(source.getByLabel('Name',{exact:true})).toHaveValue('Practice pipe centerline');
  await source.getByRole('tab',{name:'Canvas',exact:true}).click();
  await expandRegionTools(source, 'More canvas tools');
  await expect(source.getByRole('button',{name:'Preview CAD Shapes',exact:true})).toBeEnabled();
  // The SVG region outline and a visible canvas alone do not prove the PDF was painted.
  expect(await pixels(source)).toEqual(before);
}

test('the source drawing is repainted after leaving an unstarted batch',async({page})=>{
  const source=await openDrawing(page);
  const before=await pixels(source);expect(before.alpha).toBe(255);
  await source.getByRole('tab',{name:'OCR',exact:true}).click();
  await source.getByRole('button',{name:'Batch OCR review'}).click();
  await page.getByRole('region',{name:'Batch OCR review',exact:true}).getByRole('button',{name:'Back to Source Regions'}).click();
  await checkDrawing(source,before);
});

test('the same drawing and selected region return after batch cancellation',async({page})=>{
  const source=await openDrawing(page);
  const before=await pixels(source);expect(before.alpha).toBe(255);
  await source.getByRole('tab',{name:'OCR',exact:true}).click();
  await source.getByRole('button',{name:'Batch OCR review'}).click();
  const batch=page.getByRole('region',{name:'Batch OCR review',exact:true});
  let unblock:()=>void=()=>{};
  const hold=new Promise<void>(resolve=>{unblock=resolve;});
  await page.context().route(/verifiedTableWorker-[\w-]+\.js/,async route=>{
    await hold;
    await route.continue().catch(()=>undefined);
  });
  try{
    await batch.getByRole('checkbox',{name:/Practice scanned readings/}).check();
    await batch.getByRole('button',{name:'Run selected regions'}).click();
    await expect(batch.getByText('Reading',{exact:true})).toBeVisible();
    await batch.getByRole('button',{name:'Cancel batch'}).click();
    await expect(batch.getByText('Cancelled',{exact:true})).toBeVisible();
    await batch.getByRole('button',{name:'Back to Source Regions'}).click();
    await checkDrawing(source,before);
  }finally{unblock();}
});
