import { expect,test,type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

async function openFixture(page:Page) {
  await stubNativeFilePickers(page);
  const pdf=await PDFDocument.create();
  const sheet=pdf.addPage([500,625]);
  sheet.drawText('OCR AREA PUMP 274',{x:52,y:507,size:22});
  sheet.drawText('OUTSIDE THE CROP',{x:52,y:290,size:22});
  pdf.addPage([500,625]).drawText('OTHER PAGE',{x:52,y:507,size:22});
  await page.goto('./');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Browse Files'}).click()]);
  await chooser.setFiles({name:'ocr-entry.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
  await expect(page.locator('[data-page="1"] canvas').first()).toBeVisible();
}

async function markArea(page:Page,touch=false) {
  const capture=page.locator('[data-page="1"]').getByTestId('writer-overlay-capture');
  await capture.waitFor();
  const box=await capture.boundingBox();
  if(!box)throw new Error('OCR capture surface unavailable');
  const x=box.x+box.width*.08, x2=Math.min(box.x+box.width*.81, (page.viewportSize()?.width??1450)-12);
  const y=box.y+box.height*.115, y2=box.y+box.height*.26;
  await expect.poll(()=>capture.evaluate((el,point)=>document.elementFromPoint(point.x,point.y)===el,{x,y})).toBe(true);
  if(touch) {
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let i=1;i<=6;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+(x2-x)*i/6,y:y+(y2-y)*i/6}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  } else {
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x2,y2,{steps:6});await page.mouse.up();
  }
  await page.getByTestId('ocr-document-region-mode-picker').getByRole('button',{name:'text',exact:true}).click();
}

test('desktop OCR opens page recognition and area review from the same sidebar',async({page})=>{
  test.setTimeout(75_000);
  await page.setViewportSize({width:1450,height:950});
  await openFixture(page);
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  const panel=page.getByTestId('ocr-panel');
  await expect(panel.getByTestId('run-ocr-button')).toHaveText('Recognize all 2 pages');
  await panel.getByTestId('ocr-page-scope').locator('label',{hasText:'Current'}).click();
  await expect(panel.getByLabel('Recognition profile')).toBeVisible();
  await expect(panel.getByLabel('Image cleanup')).toBeVisible();
  await expect(panel.getByTestId('ocr-run-advanced-settings')).not.toHaveAttribute('open');
  await panel.getByRole('button',{name:'Read areas',exact:true}).click();
  await expect(panel.getByTestId('run-ocr-button')).toBeHidden();
  const start=panel.getByRole('button',{name:'Mark OCR area',exact:true});
  await start.click();
  await expect(page.getByText('Drag on the PDF to mark an OCR area.')).toBeVisible();
  await page.getByRole('button',{name:'Cancel area selection'}).click();
  await expect(page.getByTestId('ocr-document-region-pending')).toHaveCount(0);
  await start.click();
  await markArea(page);
  const result=panel.getByTestId('ocr-review-workspace-regions');
  await expect(result).toBeFocused();
  await expect(panel.getByTestId('run-ocr-button')).toHaveText('Recognize page 1');
  await result.getByRole('button',{name:'Run region OCR',exact:true}).click();
  const output=result.getByTestId('ocr-region-result-preview');
  await expect(output).toContainText(/OCR\s+AREA\s+PUMP\s+274/,{timeout:45_000});
  await expect(output).not.toContainText('OUTSIDE THE CROP');
  await panel.getByRole('button',{name:'Read pages',exact:true}).click();
  await expect(panel.getByTestId('run-ocr-button')).toBeVisible();
  await expect(panel.getByTestId('run-ocr-button')).toHaveText('Recognize page 1');
  await expect(result).toBeHidden();

  await panel.getByRole('button',{name:'Read areas',exact:true}).click();
  await result.getByTestId('ocr-region-export-mark').selectOption('equation');
  await result.getByLabel('Image cleanup for this area').selectOption('faint');
  await result.getByRole('button',{name:'Read visible characters'}).click();
  await expect(result.getByRole('img',{name:'Selected equation before OCR cleanup'})).toBeVisible();
  await expect(result.getByTestId('ocr-area-input-receipt')).toContainText('Contrast stretch');
  await expect(result.getByTestId('ocr-region-equation-status')).toContainText('Unresolved');
});

test('all recognition profiles apply processing defaults and allow manual cleanup',async({page})=>{
  test.setTimeout(60_000);
  await page.setViewportSize({width:1450,height:950});
  await openFixture(page);
  await page.getByRole('button',{name:'OCR',exact:true}).click();
  const panel=page.getByTestId('ocr-panel');
  const profile=panel.getByLabel('Recognition profile');
  const cleanup=panel.getByTestId('ocr-execution-preprocessing');
  const advanced=panel.getByTestId('ocr-run-advanced-settings');
  await advanced.getByText('Advanced OCR settings',{exact:true}).click();
  const preset=advanced.getByTestId('ocr-execution-preset');
  const corrections=advanced.getByTestId('ocr-execution-domain-lexicon');
  const defaultPreset=await preset.inputValue();
  expect(['balanced','fast']).toContain(defaultPreset);

  await profile.selectOption('low-quality-scan');
  await expect(cleanup).toHaveValue('unsharp-sauvola');
  await expect(preset).toHaveValue('accurate');
  await expect(corrections).toHaveValue('general');

  await cleanup.selectOption('none');
  await panel.getByRole('button',{name:'Read areas',exact:true}).click();
  await panel.getByRole('button',{name:'Read pages',exact:true}).click();
  await expect(profile).toHaveValue('low-quality-scan');
  await expect(cleanup).toHaveValue('none');
  await expect(preset).toHaveValue('accurate');
  await expect(corrections).toHaveValue('general');

  await profile.selectOption('engineering-drawing');
  await expect(cleanup).toHaveValue('sauvola');
  await expect(preset).toHaveValue('high');
  await expect(corrections).toHaveValue('engineering');

  for (const [id, expectedPreset, expectedCorrections] of [
    ['table-heavy','accurate','general'],
    ['region-only',defaultPreset,'engineering'],
    ['force-ocr',defaultPreset,'general'],
    ['clean-scan',defaultPreset,'general'],
  ]) {
    await profile.selectOption(id);
    await expect(cleanup).toHaveValue('contrast');
    await expect(preset).toHaveValue(expectedPreset);
    await expect(corrections).toHaveValue(expectedCorrections);
    if (id === 'region-only') {
      await expect(panel.getByText(/Keeps basic text grouping and skips table detection/)).toBeVisible();
    }
  }
});

test.describe('phone-width OCR',()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:1});
  test('OCR opens directly and touch selection reopens OCR instead of Pages',async({page})=>{
    await openFixture(page);
    const tabs=page.getByTestId('mobile-bottom-bar');
    const ocr=tabs.getByRole('tab',{name:'OCR',exact:true});
    await ocr.tap();
    await expect(ocr).toHaveAttribute('aria-selected','true');
    const panel=page.getByTestId('ocr-panel');
    await expect(panel.getByTestId('run-ocr-button')).toBeVisible();
    await panel.getByRole('button',{name:'Read areas',exact:true}).tap();
    await panel.getByRole('button',{name:'Mark OCR area',exact:true}).tap();
    await expect(ocr).toHaveAttribute('aria-selected','false');
    await expect(page.getByText('Drag on the PDF to mark an OCR area.')).toBeVisible();
    await markArea(page,true);
    await expect(ocr).toHaveAttribute('aria-selected','true');
    await expect(panel.getByRole('button',{name:'Run region OCR',exact:true})).toBeVisible();
    await expect(panel.getByText(/selected directly on the document/)).toBeVisible();
    await page.getByRole('button',{name:'Close sidebar'}).click();
    await expect(panel).not.toBeVisible();
    await tabs.getByRole('tab',{name:'Pages',exact:true}).click();
    await expect(tabs.getByRole('tab',{name:'Pages',exact:true})).toHaveAttribute('aria-selected','true');
    await expect(panel).not.toBeVisible();
  });
});
