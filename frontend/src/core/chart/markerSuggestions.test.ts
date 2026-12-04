import { describe,it,expect } from 'vitest';
import { classifyMarkerPatch } from './markerSuggestions';
describe('marker templates',()=>{
 it('recognizes a sufficiently resolved filled square',()=>{const r=classifyMarkerPatch((x,y)=>Math.max(Math.abs(x),Math.abs(y))<=5,0,0,5,Math.SQRT1_2,Math.SQRT1_2);expect(r?.shape).toBe('square');expect(r?.kind).toBe('filled');});
 it('does not name an empty patch',()=>expect(classifyMarkerPatch(()=>false,0,0,5,1,0)).toBeUndefined());
});
