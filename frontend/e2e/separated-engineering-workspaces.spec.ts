import { expect, test } from '@playwright/test';
import { buildTestPdf } from './fixtures/testPdf';
import { openEnggTools } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

for (const width of [1440, 390]) {
  test(`Canvas and MTO open independently and keyboard return is safe at ${width}px`, async ({page})=>{
    await page.setViewportSize({width,height:900});
    await stubNativeFilePickers(page);
    await page.goto('./');
    const file=page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'Browse Files',exact:true}).click();
    await (await file).setFiles({name:'separate-engg-tools.pdf',mimeType:'application/pdf',buffer:Buffer.from(await buildTestPdf({bodyLines:['SOURCE PDF IS UNCHANGED']}))});
    await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();

    const engg=await openEnggTools(page);
    const canvasButton=engg.getByRole('button',{name:'Canvas',exact:true});
    const takeoffButton=engg.getByRole('button',{name:'MTO Takeoff',exact:true});
    await expect(page.getByRole('button',{name:'Canvas & MTO',exact:true})).toHaveCount(0);
    await canvasButton.click();

    const canvas=page.getByRole('region',{name:'Canvas V3 workspace',exact:true});
    const takeoff=page.getByRole('region',{name:'MTO Takeoff',exact:true});
    await expect(canvas).toBeVisible();
    await expect(takeoff).toHaveCount(0);
    await expect(page.getByRole('region',{name:'Normal PDF'})).toBeHidden();
    await expect(canvas.getByRole('button',{name:'Back to PDF',exact:true})).toBeFocused();
    await canvas.getByRole('button',{name:'PDF sources',exact:true}).click();
    await expect(canvas.getByRole('region',{name:'Source Regions',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(canvas.getByRole('region',{name:'Source Regions',exact:true})).toBeHidden();
    await canvas.getByRole('button',{name:'Back to PDF',exact:true}).click();
    await expect(canvasButton).toBeFocused();
    await expect(page.getByRole('region',{name:'Normal PDF'})).toBeVisible();

    await takeoffButton.click();
    await expect(takeoff).toBeVisible();
    await expect(canvas).toHaveCount(0);
    await takeoff.getByRole('button',{name:'Close MTO Takeoff',exact:true}).press('Escape');
    await expect(takeoffButton).toBeFocused();
    await expect(page.getByRole('region',{name:'Normal PDF'})).toBeVisible();
    await expect(engg.getByRole('button',{name:'Read MTO',exact:true})).toBeEnabled();
    await expect(engg.getByRole('button',{name:'Region based OCR',exact:true})).toBeEnabled();
  });
}
