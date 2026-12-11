import {describe,it,expect} from 'vitest';
import {createPageFillToolbarSlot} from './pageFillToolbarSlot';
describe('native page fill toolbar surface',()=>{
 it('CF: no toolbar host means no canvas fallback',()=>expect(createPageFillToolbarSlot().read()).toBeNull());
 it('CF: responsive remount replaces disconnected host',()=>{const slot=createPageFillToolbarSlot(),a=document.createElement('div'),b=document.createElement('div');slot.set(a);slot.set(null);slot.set(b);expect(slot.read()).toBe(b);});
 it('CF: hidden toolbar removes the host',()=>{const slot=createPageFillToolbarSlot(),a=document.createElement('div');slot.set(a);slot.set(null);expect(slot.read()).toBeNull();});
 it('GF: stable host does not notify again',()=>{const slot=createPageFillToolbarSlot(),a=document.createElement('div');let n=0;slot.subscribe(()=>n++);slot.set(a);slot.set(a);expect(n).toBe(1);});
 it('GF: unsubscribe prevents stale notifications',()=>{const slot=createPageFillToolbarSlot();let n=0;const off=slot.subscribe(()=>n++);off();slot.set(document.createElement('div'));expect(n).toBe(0);});
});
