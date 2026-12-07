import { expect, test, type Locator, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { buildTestPdf } from './fixtures/testPdf';
import { openEnggTools } from './fixtures/enggTools';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function saveButton(page: Page, mobile: boolean): Promise<Locator> {
  if (mobile) {
    await page.getByTestId('mobile-bottom-bar').getByRole('tab', {name:'More',exact:true}).click();
  } else {
    await page.getByRole('tab',{name:'File',exact:true}).click();
  }
  return page.getByRole('button',{name:'Save',exact:true});
}

async function clickableCenter(target: Locator) {
  await target.click({trial:true});
  await expect(target).toBeInViewport();
  expect(await target.evaluate(button=>{
    const b=button.getBoundingClientRect();
    const hit=button.ownerDocument.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
    return hit===button || button.contains(hit);
  })).toBe(true);
}

for (const width of [1440, 390]) {
  test(`sticky save failure leaves retry and Engg reachable at ${width}px`,async({page})=>{
    const mobile=width<768;
    await page.setViewportSize({width,height:900});
    await stubNativeFilePickers(page);
    await page.goto('./');
    const picker=page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'Browse Files'}).click();
    await (await picker).setFiles({name:'toast-test.pdf',mimeType:'application/pdf',buffer:Buffer.from(await buildTestPdf({bodyLines:['Notification retry source witness']}))});
    await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();

    // Deny both native write and recovery download on the first attempt. The
    // regular Save error must stay until dismissed, not cover the real retry.
    await page.evaluate(()=>{
      const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){
        if (this.download.endsWith('-editable-recovery.pdf')) throw new Error('Simulated download unavailable');
        return click.call(this);
      };
      let count=0;
      window.showSaveFilePicker=async()=>{
        if (++count===1) return {createWritable:async()=>{throw new DOMException('Simulated write denial','NotAllowedError');}} as unknown as FileSystemFileHandle;
        return await (await navigator.storage.getDirectory()).getFileHandle('toast-verified-retry.pdf',{create:true});
      };
    });
    await (await saveButton(page,mobile)).click();
    const rail=page.getByRole('region',{name:'Notifications'});
    const error=rail.getByRole('alert').filter({hasText:'Save Failed'});
    await expect(error).toBeVisible();

    const tools=await openEnggTools(page);
    const lowerTool=tools.getByRole('button',{name:'Workspace tools',exact:true});
    await clickableCenter(lowerTool);
    const retry=await saveButton(page,mobile);
    await clickableCenter(retry);
    await retry.click();
    await expect(rail.getByText('Saved Successfully',{exact:true})).toBeVisible();
    await expect(error).toBeVisible();

    const bytes=await page.evaluate(async()=>{
      const file=await (await navigator.storage.getDirectory()).getFileHandle('toast-verified-retry.pdf');
      return Array.from(new Uint8Array(await (await file.getFile()).arrayBuffer()));
    });
    expect((await PDFDocument.load(Uint8Array.from(bytes))).getPageCount()).toBe(1);
    await error.getByRole('button',{name:'Dismiss notification'}).click();
    await expect(error).toHaveCount(0);
  });
}
