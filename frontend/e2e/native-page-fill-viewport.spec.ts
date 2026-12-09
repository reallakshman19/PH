import { expect, test } from '@playwright/test';
import { PDFDocument, PDFName, PDFArray, degrees } from 'pdf-lib';
import { stubNativeFilePickers } from './fixtures/stubNativeFilePickers';

test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });

test('removing native fills on page six preserves the continuous viewport across revisions', async ({ page }) => {
  test.setTimeout(120_000);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont('Helvetica');
  for (let index=0; index<16; index++) {
    const sheet = doc.addPage(index===2 ? [420,640] : [612,792]);
    if(index===2) sheet.setRotation(degrees(90));
    sheet.drawText('Page '+(index+1)+' original native text', {x:90,y:sheet.getHeight()-100,size:12,font});
    if(index===5) {
      const key=PDFName.of('Contents'), text=sheet.node.lookup(key,PDFArray).asArray();
      const fill=doc.context.register(doc.context.flateStream('q 1 1 0 rg 80 685 160 16 re f 80 650 160 16 re f 80 615 160 16 re f 80 580 160 16 re f Q\n'));
      sheet.node.set(key,doc.context.obj([fill,...text]));
    }
  }
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'Browse Files',exact:true}).click();
  await (await chooser).setFiles({name:'native-fill-viewport.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await page.getByRole('button',{name:/^Page 6\b/}).click();
  const viewport=page.getByRole('region',{name:'PDF viewport'});
  const toggle=page.locator('[data-page="6"]').getByTestId('native-page-fills-toggle');
  await expect(toggle).toHaveText('Page fills (4)');
  // Monitor the actual scroll host across the whole commit, not only final position.
  const trace = await viewport.evaluateHandle(host => {
    const slot=host.querySelector('[data-workspace-page-slot="6"]');
    if(!slot) throw Error('Page six slot not mounted');
    const state={host,slot,startTop:host.scrollTop,startLeft:host.scrollLeft,
      startY:slot.getBoundingClientRect().top, maxY:0,maxTop:0,maxLeft:0,detached:false,frames:0,running:false,raf:0};
    return state;
  });
  try {
    for(let count=4;count>1;count--){
      if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
      const hit=page.locator('[data-page="6"]').getByTestId('native-page-fill-hit').first();
      await hit.click();
      const remove=page.getByRole('button',{name:'Remove fill',exact:true});
      await remove.scrollIntoViewIfNeeded();
      await trace.evaluate(s=>{
        s.startTop=s.host.scrollTop;s.startLeft=s.host.scrollLeft;s.startY=s.slot.getBoundingClientRect().top;
        s.maxY=0;s.maxTop=0;s.maxLeft=0;s.detached=false;s.frames=0;s.running=true;
        const sample=()=>{
          if(!s.running)return;
          s.frames++;
          if(!s.host.isConnected||!s.slot.isConnected)s.detached=true;
          else {
            s.maxTop=Math.max(s.maxTop,Math.abs(s.host.scrollTop-s.startTop));
            s.maxLeft=Math.max(s.maxLeft,Math.abs(s.host.scrollLeft-s.startLeft));
            s.maxY=Math.max(s.maxY,Math.abs(s.slot.getBoundingClientRect().top-s.startY));
          }
          s.raf=requestAnimationFrame(sample);
        };
        s.raf=requestAnimationFrame(sample);
      });
      await remove.click();
      await expect(toggle).toHaveText('Page fills ('+(count-1)+')');
      await expect(page.locator('[data-page="6"] canvas')).toBeVisible();
      const result=await trace.evaluate(s=>{
        s.running=false;cancelAnimationFrame(s.raf);
        return {detached:s.detached||!s.host.isConnected||!s.slot.isConnected,frames:s.frames,
          dy:Math.max(s.maxY,Math.abs(s.slot.getBoundingClientRect().top-s.startY)),
          top:Math.max(s.maxTop,Math.abs(s.host.scrollTop-s.startTop)),
          left:Math.max(s.maxLeft,Math.abs(s.host.scrollLeft-s.startLeft))};
      });
      expect(result.detached).toBe(false);
      expect(result.frames).toBeGreaterThan(0);
      expect(result.top).toBeLessThanOrEqual(2);
      expect(result.left).toBeLessThanOrEqual(2);
      expect(result.dy).toBeLessThanOrEqual(2);
    }
    // Existing history remains usable; the same viewport is retained on undo/redo.
    await page.getByTitle('Undo',{exact:true}).click();
    await expect(toggle).toHaveText('Page fills (2)');
    expect(await trace.evaluate(s=>s.host.isConnected&&s.slot.isConnected)).toBe(true);
    await page.getByTitle('Redo',{exact:true}).click();
    await expect(toggle).toHaveText('Page fills (1)');
    expect(await trace.evaluate(s=>s.host.isConnected&&s.slot.isConnected)).toBe(true);
  } finally {
    await trace.evaluate(s=>{s.running=false;cancelAnimationFrame(s.raf);}).catch(()=>undefined);
    await trace.dispose();
  }
});
