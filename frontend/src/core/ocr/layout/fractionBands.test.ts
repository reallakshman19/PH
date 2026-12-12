import {describe,it,expect} from 'vitest';
import {measureFractionBands,type FractionLine,type PixelRect} from './fractionBands';
function fixture(){
 const width=400,height=420,gray=new Uint8Array(width*height).fill(255);
 const lines:FractionLine[]=Array.from({length:4},(_,i)=>({text:'A source paragraph has a stable measured line of text',box:{x:12,y:10+i*35,width:160,height:20}}));
 const target={text:'x=2',box:{x:40,y:230,width:90,height:55}};lines.push(target);
 const paint=(r:PixelRect)=>{for(let y=r.y;y<r.y+r.height;y++)gray.fill(20,y*width+r.x,y*width+r.x+r.width);};
 const rule={x:80,y:257,width:32,height:2},numerator={x:86,y:235,width:20,height:12},denominator={x:91,y:267,width:10,height:12};
 [rule,numerator,denominator].forEach(paint);
 const clear=(r:PixelRect)=>{for(let y=r.y;y<r.y+r.height;y++)gray.fill(255,y*width+r.x,y*width+r.x+r.width);};
 return {width,height,gray,lines,target,rule,numerator,denominator,clear};
}
const run=(f:ReturnType<typeof fixture>,tables:PixelRect[]=[])=>measureFractionBands(f.gray,f.width,f.height,f.lines,tables);
describe('measured fraction region ownership',()=>{
 it('CF1 separates a physical horizontal bar and two observed ink bands',()=>{const f=fixture();expect(run(f)).toEqual([{line:f.target,rule:f.rule,numerator:f.numerator,denominator:f.denominator}]);});
 it('CF2 missing bar cannot create a fraction',()=>{const f=fixture();f.clear(f.rule);expect(run(f)).toEqual([]);});
 it('CF3 missing numerator cannot create a fraction',()=>{const f=fixture();f.clear(f.numerator);expect(run(f)).toEqual([]);});
 it('CF4 missing denominator cannot create a fraction',()=>{const f=fixture();f.clear(f.denominator);expect(run(f)).toEqual([]);});
 it('CF5 physical table ownership excludes equation candidates',()=>{const f=fixture();expect(run(f,[f.target.box])).toEqual([]);});
 it('GF1 deterministic and immutable input',()=>{const f=fixture(),before=f.gray.slice();expect(run(f)).toEqual(run(f));expect(f.gray).toEqual(before);});
 it('GF2 invalid raster and absent body evidence yield no claims',()=>{const f=fixture();expect(measureFractionBands(f.gray,1,f.height,f.lines,[])).toEqual([]);f.lines=[f.target];expect(run(f)).toEqual([]);});
});
