import {expect,type Page} from '@playwright/test';
export async function openWriterReviewMode(page:Page){
  const mobile=page.getByTestId('mobile-bottom-bar');
  if(await mobile.isVisible()){
    await mobile.getByRole('tab',{name:'More',exact:true}).click();
    const mode=page.getByRole('tab',{name:'Write',exact:true});
    await expect(mode).toBeVisible();
    await mode.click();
  }else await page.getByRole('tab',{name:'Write',exact:true}).click();
}
export async function openVerifiedOcrArea(page:Page){
  const mobile=page.getByTestId('mobile-bottom-bar');
  if(await mobile.isVisible()){
    // The same OCR Area command reveals the mobile drawer after selection.
    await mobile.getByRole('tab',{name:'Annotate',exact:true}).click();
  }else{
    await page.getByRole('button',{name:'OCR',exact:true}).click();
    await page.getByRole('tab',{name:'Annotate',exact:true}).click();
  }
  await page.getByRole('button',{name:'More',exact:true}).click();
  await page.getByRole('menuitem',{name:/OCR Area/}).click();
}
export async function openNativeReview(page:Page){
  const mobile=page.getByTestId('mobile-bottom-bar');
  if(await mobile.isVisible()){
    await mobile.getByRole('tab',{name:'More',exact:true}).click();
    await page.getByTestId('mobile-open-pdf-text').click();
  }else await page.getByTitle('PDF text',{exact:true}).click();
  await expect(page.getByTestId('existing-text-inspector')).toBeVisible();
}
