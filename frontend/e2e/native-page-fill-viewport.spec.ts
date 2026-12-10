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
  await expect(toggle).toHaveAttribute('data-load-state','idle');
  await toggle.click();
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


// Exercise the same mutation and viewport paths at both desktop widths and
// through each real layout selector. Keep the original page-six regression.
for (const width of [1080,1440]) {
  for (const mode of ['Continuous','Single','Two-Page'] as const) {
    test('fill mutation continuity: '+mode+' at '+width+'px', async ({page})=>{
      test.setTimeout(120_000);
      await page.setViewportSize({width,height:1000});
      const doc=await PDFDocument.create();
      const font=await doc.embedFont('Helvetica');
      for(let i=0;i<4;i++){
        const sheet=doc.addPage([612,792]);
        sheet.drawText('Native text page '+(i+1),{x:90,y:692,font,size:12});
        if(i===1){
          const key=PDFName.of('Contents'), text=sheet.node.lookup(key,PDFArray).asArray();
          const fill=doc.context.register(doc.context.flateStream('q 1 1 0 rg 80 685 150 16 re f 80 650 150 16 re f Q\n'));
          sheet.node.set(key,doc.context.obj([fill,...text]));
        }
      }
      await stubNativeFilePickers(page);
      await page.goto('./');
      const chooser=page.waitForEvent('filechooser');
      await page.getByRole('button',{name:'Browse Files',exact:true}).click();
      await (await chooser).setFiles({name:'fill-mode-matrix.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
      await page.getByRole('button',{name:/^Page 2\b/}).click();
      await page.getByRole('tab',{name:'View',exact:true}).click();
      await page.getByRole('button',{name:mode,exact:true}).click();
      const viewport=page.getByRole('region',{name:'PDF viewport'});
      const surface=page.locator('[data-page="2"]');
      const toggle=surface.getByTestId('native-page-fills-toggle');
      const hits=surface.getByTestId('native-page-fill-hit');
      const select=async()=>{
        if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
        await hits.first().click();
      };
      // Observe both axes and the physical page slot for the entire edit.
      // Setup gestures and browser scroll-into-view are outside measurement.
      const measure=async(button:ReturnType<typeof page.getByRole>, count:number, verify?:()=>Promise<void>)=>{
        await button.scrollIntoViewIfNeeded();
        const priorRevision=await toggle.getAttribute('data-revision-id');
        expect(priorRevision).toBeTruthy();
        const trace=await viewport.evaluateHandle(host=>{
          const slot=host.querySelector('[data-workspace-page-slot="2"]');
          if(!slot)throw Error('Page slot missing');
          const s={host,slot,top:host.scrollTop,left:host.scrollLeft,y:slot.getBoundingClientRect().top,
            x:slot.getBoundingClientRect().left,max:0,detached:false,frames:0,running:true,raf:0};
          const sample=()=>{
            if(!s.running)return;
            s.frames++;
            if(!host.isConnected||!slot.isConnected)s.detached=true;
            else s.max=Math.max(s.max,Math.abs(host.scrollTop-s.top),Math.abs(host.scrollLeft-s.left),
              Math.abs(slot.getBoundingClientRect().top-s.y),Math.abs(slot.getBoundingClientRect().left-s.x));
            s.raf=requestAnimationFrame(sample);
          };
          s.raf=requestAnimationFrame(sample);
          return s;
        });
        try{
          await button.click();
          await expect(toggle).not.toHaveAttribute('data-revision-id',priorRevision!);
          await expect(toggle).toHaveText('Page fills ('+count+')');
          await expect(surface.locator('canvas')).toBeVisible();
          const result=await trace.evaluate(s=>{
            s.running=false;cancelAnimationFrame(s.raf);
            return {detached:s.detached||!s.host.isConnected||!s.slot.isConnected,frames:s.frames,max:Math.max(s.max,
              Math.abs(s.host.scrollTop-s.top),Math.abs(s.host.scrollLeft-s.left),
              Math.abs(s.slot.getBoundingClientRect().top-s.y),Math.abs(s.slot.getBoundingClientRect().left-s.x))};
          });
          expect(result.detached).toBe(false);
          expect(result.frames).toBeGreaterThan(0);
          expect(result.max).toBeLessThanOrEqual(2);
        }finally{
          await trace.evaluate(s=>{s.running=false;cancelAnimationFrame(s.raf);}).catch(()=>undefined);
          await trace.dispose();
        }
        await verify?.();
      };
      await expect(toggle).toHaveAttribute('data-load-state','idle');
      await select();
      await expect(toggle).toHaveText('Page fills (2)');
      await surface.getByLabel('Fill color').fill('#00ff00');
      await measure(surface.getByRole('button',{name:'Apply color',exact:true}),2,async()=>{
        await expect(toggle).toHaveText('Page fills (2)');
        if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
        await expect(hits.first()).toHaveAttribute('data-fill-color','#00ff00');
      });
      await select();
      const originalLeft=await hits.first().evaluate(el=>parseFloat((el as HTMLElement).style.left));
      await surface.getByLabel('Move X in PDF points').fill('12');
      await surface.getByLabel('Move Y in PDF points').fill('0');
      await measure(surface.getByRole('button',{name:'Move',exact:true}),2,async()=>{
        await expect(toggle).toHaveText('Page fills (2)');
        if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
        await expect.poll(()=>hits.first().evaluate(el=>parseFloat((el as HTMLElement).style.left))).toBeGreaterThan(originalLeft+1);
      });
      await select();
      await measure(surface.getByRole('button',{name:'Remove fill',exact:true}),1);
      await page.getByTitle('Undo',{exact:true}).click();
      await expect(toggle).toHaveText('Page fills (2)');
      await page.getByTitle('Redo',{exact:true}).click();
      await expect(toggle).toHaveText('Page fills (1)');
    });
  }
}


test('same-revision zoom retains a painted raster until its replacement is ready', async ({page})=>{
  const doc=await PDFDocument.create();
  const sheet=doc.addPage([612,792]);
  // Real PDF paint covers the normalized centre at every zoom.
  const fill=doc.context.register(doc.context.flateStream('q 1 1 0 rg 200 280 220 230 re f Q\n'));
  sheet.node.set(PDFName.of('Contents'),fill);
  await stubNativeFilePickers(page);
  await page.goto('./');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'Browse Files',exact:true}).click();
  await (await chooser).setFiles({name:'zoom-raster.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  const surface=page.locator('[data-page="1"]');
  const canvas=surface.locator('canvas[data-raster-current]');
  const sample=()=>canvas.evaluate(el=>{
    const c=el as HTMLCanvasElement;
    if(!c.width||!c.height)return [];
    return Array.from(c.getContext('2d')!.getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data);
  });
  await expect(canvas).toHaveAttribute('data-raster-current','true');
  expect(await sample()).toEqual([255,255,0,255]);
  for(const name of ['Zoom in','Zoom out','Zoom in','Zoom out']){
    const button=page.getByRole('button',{name,exact:true});
    const before=await canvas.evaluate(el=>(el as HTMLCanvasElement).width);
    const trace=await canvas.evaluateHandle(el=>{
      const c=el as HTMLCanvasElement;
      const state={c,running:true,raf:0,frames:0,blank:0,detached:false};
      const tick=()=>{
        if(!state.running)return;
        state.frames++;
        if(!c.isConnected)state.detached=true;
        else if(!c.width||!c.height)state.blank++;
        else {
          const rgba=c.getContext('2d')!.getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data;
          if(rgba[0]!==255||rgba[1]!==255||rgba[2]!==0||rgba[3]!==255)state.blank++;
        }
        state.raf=requestAnimationFrame(tick);
      };
      state.raf=requestAnimationFrame(tick);
      return state;
    });
    try {
      await button.click();
      await expect.poll(()=>canvas.evaluate(el=>(el as HTMLCanvasElement).width)).not.toBe(before);
      await expect(canvas).toHaveAttribute('data-raster-current','true');
      expect(await sample()).toEqual([255,255,0,255]);
      const result=await trace.evaluate(s=>{
        s.running=false;cancelAnimationFrame(s.raf);
        return {frames:s.frames,blank:s.blank,detached:s.detached||!s.c.isConnected};
      });
      expect(result.frames).toBeGreaterThan(0);
      expect(result.blank).toBe(0);
      expect(result.detached).toBe(false);
    }finally{
      await trace.evaluate(s=>{s.running=false;cancelAnimationFrame(s.raf);}).catch(()=>undefined);
      await trace.dispose();
    }
  }
});
