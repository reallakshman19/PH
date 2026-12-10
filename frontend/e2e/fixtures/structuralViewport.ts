import {expect,type Page} from '@playwright/test';

/** Structural changes can move page slots. Only the scroll host must survive;
 * existing scenario-specific assertions prove physical content and page anchor. */
export async function captureStructuralViewport(page:Page) {
  const viewport=page.getByRole('region',{name:'PDF viewport'});
  const handle=await viewport.evaluateHandle(host=>{
    const state={host,detached:false,observer:null as MutationObserver|null};
    state.observer=new MutationObserver(records=>{
      for(const record of records) for(const node of record.removedNodes)
        if(node===host||node.contains(host))state.detached=true;
    });
    state.observer.observe(host.ownerDocument.documentElement,{childList:true,subtree:true});
    return state;
  });
  return {
    assertRetained:async()=>{
      await expect(viewport).toBeVisible();
      await expect(viewport.locator('canvas[data-raster-current="true"]').first()).toBeVisible();
      expect(await handle.evaluate(s=>s.host.isConnected&&!s.detached)).toBe(true);
    },
    dispose:async()=>{
      await handle.evaluate(s=>s.observer?.disconnect()).catch(()=>undefined);
      await handle.dispose();
    },
  };
}
