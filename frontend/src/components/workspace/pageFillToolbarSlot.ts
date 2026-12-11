/** The real desktop/mobile context toolbar owns the mount point. A callback
 * ref also handles toolbar hide/restore and responsive shell remounts. */
export function createPageFillToolbarSlot(){
 let node:HTMLDivElement|null=null;
 const listeners=new Set<()=>void>();
 return {
  read:()=>node,
  set:(next:HTMLDivElement|null)=>{if(next!==node){node=next;listeners.forEach(fn=>fn());}},
  subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};},
 };
}
export const pageFillToolbarSlot=createPageFillToolbarSlot();

export function setPageFillToolbarSlot(node:HTMLDivElement|null){pageFillToolbarSlot.set(node);}
