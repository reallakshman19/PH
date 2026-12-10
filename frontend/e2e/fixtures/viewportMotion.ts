import { expect, type Page, type TestInfo } from '@playwright/test';

interface MotionOptions {
  pageNumber: number;
  label: string;
  /** Only overlay/state actions on identical PDF bytes require the same raster. */
  retainRaster?: boolean;
}

/** Observe the real DOM throughout a committed action. No store injection or
 * fake viewport. Setup/scrollIntoView belongs outside this measurement. */
export async function measureViewportMotion(
  page: Page, testInfo: TestInfo, options: MotionOptions, action: () => Promise<void>,
) {
  const viewport = page.getByRole('region', {name:'PDF viewport'});
  const surface = page.locator('[data-page="'+options.pageNumber+'"]');
  if(options.retainRaster) await expect(surface.locator('canvas[data-raster-current]')).toHaveAttribute('data-raster-current','true');
  const handle = await viewport.evaluateHandle((host, {pageNumber,retainRaster})=>{
    const slot = host.querySelector('[data-workspace-page-slot="'+pageNumber+'"]');
    if(!slot)throw Error('Missing physical page slot');
    const canvas = slot.querySelector('canvas[data-raster-current]');
    if(retainRaster&&!canvas)throw Error('Missing initial PDF raster');
    const initial=slot.getBoundingClientRect();
    const state={host,slot,canvas,top:host.scrollTop,left:host.scrollLeft,x:initial.left,y:initial.top,
      frames:0,maxTop:0,maxLeft:0,maxX:0,maxY:0,detached:false,rasterLost:false,raf:0,running:true,
      observer:null as MutationObserver|null};
    const sample=()=>{
      if(!state.running)return;
      state.frames++;
      if(!host.isConnected||!slot.isConnected)state.detached=true;
      else {
        const rect=slot.getBoundingClientRect();
        state.maxTop=Math.max(state.maxTop,Math.abs(host.scrollTop-state.top));
        state.maxLeft=Math.max(state.maxLeft,Math.abs(host.scrollLeft-state.left));
        state.maxX=Math.max(state.maxX,Math.abs(rect.left-state.x));
        state.maxY=Math.max(state.maxY,Math.abs(rect.top-state.y));
      }
      if(retainRaster&&(!canvas?.isConnected||canvas.getAttribute('data-raster-current')!=='true'))state.rasterLost=true;
      state.raf=requestAnimationFrame(sample);
    };
    // Detect transient removals even when detach/reinsert occurs between frames.
    state.observer=new MutationObserver(records=>{
      for(const record of records){
        for(const node of record.removedNodes){
          if(node===host||node===slot||node.contains(host)||node.contains(slot))state.detached=true;
          if(retainRaster&&canvas&&(node===canvas||node.contains(canvas)))state.rasterLost=true;
        }
        if(retainRaster&&record.target===canvas&&record.type==='attributes'
          &&canvas?.getAttribute('data-raster-current')!=='true')state.rasterLost=true;
      }
    });
    state.observer.observe(host.ownerDocument.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-raster-current']});
    state.raf=requestAnimationFrame(sample);
    return state;
  },{pageNumber:options.pageNumber,retainRaster:Boolean(options.retainRaster)});
  try{
    await action();
    // Sample at least two additional actual paint opportunities after the
    // operation's own completion/readback condition.
    await viewport.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const result=await handle.evaluate(s=>{
      s.running=false;cancelAnimationFrame(s.raf);s.observer?.disconnect();
      return {frames:s.frames,detached:s.detached||!s.host.isConnected||!s.slot.isConnected,
        rasterLost:s.rasterLost,maxTop:s.maxTop,maxLeft:s.maxLeft,maxX:s.maxX,maxY:s.maxY};
    });
    await testInfo.attach(options.label+'-viewport-motion',{body:JSON.stringify(result,null,2),contentType:'application/json'});
    expect(result.frames).toBeGreaterThan(0);
    expect(result.detached,options.label+' detached viewport').toBe(false);
    if(options.retainRaster)expect(result.rasterLost,options.label+' repainted unchanged PDF').toBe(false);
    expect(Math.max(result.maxTop,result.maxLeft,result.maxX,result.maxY),options.label+' unintended CSS-pixel displacement').toBeLessThanOrEqual(2);
    return result;
  }finally{
    await handle.evaluate(s=>{s.running=false;cancelAnimationFrame(s.raf);s.observer?.disconnect();}).catch(()=>undefined);
    await handle.dispose();
  }
}
