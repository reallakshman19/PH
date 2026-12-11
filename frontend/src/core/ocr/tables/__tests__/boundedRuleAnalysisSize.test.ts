import {describe,it,expect} from 'vitest';
import {boundedRuleAnalysisSize as size} from '../boundedRuleAnalysisSize';
describe('bounded full page ruling analysis',()=>{
 it('CF: ordinary A4 300 DPI exceeds old limit but remains analyzable',()=>{const s=size(2480,3508,8_000_000,true)!;expect(s.resampled).toBe(true);expect(s.width*s.height).toBeLessThanOrEqual(8_000_000);});
 it('CF: large A3 600 DPI maintains both axes without overflow',()=>{const s=size(7016,9921,8_000_000,true)!;expect(s.width*s.height).toBeLessThanOrEqual(8_000_000);expect(s.width/s.height).toBeCloseTo(7016/9921,3);});
 it('CF: invalid/degenerate geometry does not manufacture a raster',()=>{for(const [w,h] of [[0,100],[Infinity,100],[1,1],[1.5,100]])expect(size(w,h,8_000_000,true)).toBeUndefined();});
 it('GF: already bounded exact raster keeps original dimensions',()=>expect(size(2000,3000,8_000_000,true)).toEqual({width:2000,height:3000,resampled:false}));
 it('GF: selected-region oversized behavior unchanged',()=>expect(size(2480,3508,8_000_000,false)).toBeUndefined());
});
